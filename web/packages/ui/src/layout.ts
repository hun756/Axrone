import { clamp } from '@axrone/numeric';
import { resolveLength } from './layout/normalization';
import type {
    AlignMode,
    EdgeInsets,
    LayoutBox,
    LengthKind,
    ReadonlyColor,
    ResolvedLayout,
    SizeLike,
} from './types';

export {
    compileLength,
    compileLayoutInput,
    normalizeAnchor,
    normalizeCorners,
    normalizeEdges,
    resolveLength,
} from './layout/normalization';

export {
    resolveCanvasScale,
    canvasScaleToTransform,
    mapViewportPointToCanvas,
} from './layout/canvas-scaler';
export type { CanvasScaleResult } from './layout/canvas-scaler';

export interface LayoutTreeAdapter<TNode> {
    readonly root: TNode;
    getLayout(node: TNode): ResolvedLayout;
    getFirstChild(node: TNode): TNode | null;
    getNextSibling(node: TNode): TNode | null;
    measureContent(node: TNode, constraints: Readonly<SizeLike>): SizeLike;
    setBox(node: TNode, box: LayoutBox): void;
    isVisible(node: TNode): boolean;
    /** Optional allocation-free read of the last laid-out box. */
    readBox?(node: TNode, out: MutableBox): void;
}

interface MutableBox {
    x: number;
    y: number;
    width: number;
    height: number;
    contentX: number;
    contentY: number;
    contentWidth: number;
    contentHeight: number;
}

interface MeasuredChild<TNode> {
    readonly node: TNode;
    readonly layout: ResolvedLayout;
    width: number;
    height: number;
    readonly margin: EdgeInsets;
    readonly grow: number;
    readonly shrink: number;
}

const isFixedLength = (length: { readonly kind: LengthKind }): boolean =>
    length.kind === 'px' || length.kind === 'percent' || length.kind === 'viewport';

const sumHorizontal = (edges: EdgeInsets): number => edges.left + edges.right;
const sumVertical = (edges: EdgeInsets): number => edges.top + edges.bottom;

const createBox = (
    x: number,
    y: number,
    width: number,
    height: number,
    padding: EdgeInsets,
    contentOffsetX: number,
    contentOffsetY: number
): LayoutBox => ({
    x,
    y,
    width,
    height,
    contentX: x + padding.left - contentOffsetX,
    contentY: y + padding.top - contentOffsetY,
    contentWidth: Math.max(0, width - sumHorizontal(padding)),
    contentHeight: Math.max(0, height - sumVertical(padding)),
});

export class UILayoutEngine<TNode> {
    private layoutPasses = 0;
    private viewportWidth = 0;
    private viewportHeight = 0;
    private readonly measureCache = new Map<TNode, Map<number, Map<number, SizeLike>>>();
    // Reusable layout scratch indexed by recursion depth: a nested stack parent
    // must never clear its ancestor's in-progress child array.
    private readonly _measuredChildPool = new Map<TNode, MeasuredChild<TNode>>();
    private readonly _flowChildrenPool: MeasuredChild<TNode>[][] = [];
    private readonly _linePool: MeasuredChild<TNode>[][][] = [];
    private _layoutDepth = 0;
    private _activeDirtyNodes: ReadonlySet<TNode> | null = null;
    private readonly _cachedBoxScratch: MutableBox = {
        x: 0, y: 0, width: 0, height: 0,
        contentX: 0, contentY: 0, contentWidth: 0, contentHeight: 0,
    };

    compute(adapter: LayoutTreeAdapter<TNode>, viewport: Readonly<SizeLike>): void {
        this.layoutPasses = 0;
        this.measureCache.clear();
        this._measuredChildPool.clear();
        this.viewportWidth = viewport.width;
        this.viewportHeight = viewport.height;
        this.layoutNode(adapter, adapter.root, 0, 0, viewport.width, viewport.height, viewport.width, viewport.height);
    }

    /**
     * Invalidate cached measurements for one node and its ancestors.
     * Ancestors are conservative: an auto-sized parent's own measurement may
     * depend on a descendant's size, so its cached size must be recomputed too.
     */
    invalidateMeasure(
        node: TNode,
        getParent: (node: TNode) => TNode | null
    ): void {
        let current: TNode | null = node;
        while (current !== null) {
            this.measureCache.delete(current);
            current = getParent(current);
        }
    }

    /**
     * Re-layout a single subtree using its existing box position and size as
     * constraints. This is an optimization for style/position-only changes
     * where the parent's allocation has not changed.
     */
    computeSubtree(
        adapter: LayoutTreeAdapter<TNode>,
        viewport: Readonly<SizeLike>,
        node: TNode,
        x: number,
        y: number,
        availableWidth: number,
        availableHeight: number,
        dirtyNodes: ReadonlySet<TNode> | null = null
    ): void {
        this.viewportWidth = viewport.width;
        this.viewportHeight = viewport.height;
        // Cached measurements for unchanged nodes stay valid. Callers
        // invalidate the dirty nodes (and their ancestors) before calling this.
        // Do NOT force the node's size — let it measure itself within the
        // available space so that updated layout properties (e.g. width change)
        // are honoured.
        this._activeDirtyNodes = dirtyNodes;
        try {
            this.layoutNode(adapter, node, x, y, availableWidth, availableHeight);
        } finally {
            this._activeDirtyNodes = null;
        }
    }

    /**
     * Re-layout a single absolutely positioned (or overlay) child directly
     * against an unchanged parent box without walking clean siblings.
     */
    layoutAbsoluteChildForParent(
        adapter: LayoutTreeAdapter<TNode>,
        viewport: Readonly<SizeLike>,
        child: TNode,
        parentBox: LayoutBox
    ): void {
        if (!adapter.isVisible(child)) {
            return;
        }
        this.viewportWidth = viewport.width;
        this.viewportHeight = viewport.height;
        this.layoutAbsoluteChild(adapter, child, parentBox);
    }

    getLayoutPassCount(): number {
        return this.layoutPasses;
    }

    private measureNode(
        adapter: LayoutTreeAdapter<TNode>,
        node: TNode,
        availableWidth: number,
        availableHeight: number
    ): SizeLike {
        let nodeCache = this.measureCache.get(node);
        if (nodeCache) {
            const widthCache = nodeCache.get(availableWidth);
            if (widthCache) {
                const cached = widthCache.get(availableHeight);
                if (cached) {
                    return cached;
                }
            }
        }
        this.layoutPasses += 1;
        if (!adapter.isVisible(node)) {
            return { width: 0, height: 0 };
        }
        const layout = adapter.getLayout(node);
        const hasChildren = adapter.getFirstChild(node) !== null;
        const padding = layout.padding;
        const intrinsicAvailableWidth = layout.width.kind === 'auto' || layout.width.kind === 'content'
            ? Number.POSITIVE_INFINITY
            : Math.max(0, resolveLength(layout.width, availableWidth, availableWidth, this.viewportWidth) - sumHorizontal(padding));
        const intrinsicAvailableHeight = layout.height.kind === 'auto' || layout.height.kind === 'content'
            ? Number.POSITIVE_INFINITY
            : Math.max(0, resolveLength(layout.height, availableHeight, availableHeight, this.viewportHeight) - sumVertical(padding));
        const content = hasChildren
            ? this.measureChildren(adapter, node, intrinsicAvailableWidth, intrinsicAvailableHeight)
            : adapter.measureContent(node, {
                  width: intrinsicAvailableWidth,
                  height: intrinsicAvailableHeight,
              });
        let width = resolveLength(
            layout.width,
            availableWidth,
            content.width + sumHorizontal(padding),
            this.viewportWidth
        );
        let height = resolveLength(
            layout.height,
            availableHeight,
            content.height + sumVertical(padding),
            this.viewportHeight
        );
        if (layout.aspectRatio > 0) {
            const widthAuto = layout.width.kind === 'auto' || layout.width.kind === 'content';
            const heightAuto = layout.height.kind === 'auto' || layout.height.kind === 'content';
            if (widthAuto && !heightAuto) {
                width = height * layout.aspectRatio;
            } else if (heightAuto && !widthAuto) {
                height = width / layout.aspectRatio;
            } else if (widthAuto && heightAuto) {
                height = width / layout.aspectRatio;
            }
        }
        const result = {
            width: clamp(width, layout.minWidth, layout.maxWidth),
            height: clamp(height, layout.minHeight, layout.maxHeight),
        };
        if (!nodeCache) {
            nodeCache = new Map();
            this.measureCache.set(node, nodeCache);
        }
        let widthCache = nodeCache.get(availableWidth);
        if (!widthCache) {
            widthCache = new Map();
            nodeCache.set(availableWidth, widthCache);
        }
        widthCache.set(availableHeight, result);
        return result;
    }

    private measureChildren(
        adapter: LayoutTreeAdapter<TNode>,
        node: TNode,
        availableWidth: number,
        availableHeight: number
    ): SizeLike {
        const layout = adapter.getLayout(node);
        if (layout.display === 'overlay') {
            let width = 0;
            let height = 0;
            for (let child = adapter.getFirstChild(node); child !== null; child = adapter.getNextSibling(child)) {
                if (!adapter.isVisible(child)) {
                    continue;
                }
                const childLayout = adapter.getLayout(child);
                const measured = this.measureNode(adapter, child, availableWidth, availableHeight);
                width = Math.max(width, measured.width + sumHorizontal(childLayout.margin));
                height = Math.max(height, measured.height + sumVertical(childLayout.margin));
            }
            return { width, height };
        }
        const horizontal = layout.direction === 'row';
        let main = 0;
        let cross = 0;
        let first = true;
        for (let child = adapter.getFirstChild(node); child !== null; child = adapter.getNextSibling(child)) {
            if (!adapter.isVisible(child)) {
                continue;
            }
            const childLayout = adapter.getLayout(child);
            if (childLayout.position === 'absolute') {
                continue;
            }
            const measured = this.measureNode(
                adapter,
                child,
                horizontal ? Number.POSITIVE_INFINITY : availableWidth,
                horizontal ? availableHeight : Number.POSITIVE_INFINITY
            );
            const outerMain = horizontal
                ? measured.width + childLayout.margin.left + childLayout.margin.right
                : measured.height + childLayout.margin.top + childLayout.margin.bottom;
            const outerCross = horizontal
                ? measured.height + childLayout.margin.top + childLayout.margin.bottom
                : measured.width + childLayout.margin.left + childLayout.margin.right;
            if (!first) {
                main += layout.gap;
            }
            first = false;
            main += outerMain;
            cross = Math.max(cross, outerCross);
        }
        return horizontal ? { width: main, height: cross } : { width: cross, height: main };
    }

    private layoutNode(
        adapter: LayoutTreeAdapter<TNode>,
        node: TNode,
        x: number,
        y: number,
        availableWidth: number,
        availableHeight: number,
        forcedWidth?: number,
        forcedHeight?: number
    ): SizeLike {
        const layout = adapter.getLayout(node);
        const base = this.measureNode(adapter, node, availableWidth, availableHeight);
        const measured = {
            width: forcedWidth ?? base.width,
            height: forcedHeight ?? base.height,
        };
        const box = createBox(
            x,
            y,
            measured.width,
            measured.height,
            layout.padding,
            layout.contentOffsetX,
            layout.contentOffsetY
        );
        adapter.setBox(node, box);
        if (adapter.getFirstChild(node) !== null) {
            if (layout.display === 'overlay') {
                this.layoutOverlayChildren(adapter, node, box);
            } else {
                this.layoutStackChildren(adapter, node, box);
            }
        }
        return measured;
    }

    private canUseFixedStackFastPath(
        adapter: LayoutTreeAdapter<TNode>,
        node: TNode,
        layout: ResolvedLayout
    ): boolean {
        if (!adapter.readBox || layout.display !== 'stack' || layout.flexWrap !== 'no-wrap') {
            return false;
        }
        if (!isFixedLength(layout.width) || !isFixedLength(layout.height) || layout.alignItems === 'stretch') {
            return false;
        }
        for (let child = adapter.getFirstChild(node); child !== null; child = adapter.getNextSibling(child)) {
            if (!adapter.isVisible(child) || adapter.getFirstChild(child) !== null) {
                return false;
            }
            const childLayout = adapter.getLayout(child);
            if (
                childLayout.position === 'absolute' ||
                !isFixedLength(childLayout.width) ||
                !isFixedLength(childLayout.height) ||
                childLayout.grow !== 0 ||
                childLayout.shrink !== 0 ||
                childLayout.alignSelf === 'stretch'
            ) {
                return false;
            }
        }
        return true;
    }

    private layoutStackChildren(adapter: LayoutTreeAdapter<TNode>, node: TNode, box: LayoutBox): void {
        const layout = adapter.getLayout(node);
        const dirtyNodes = this._activeDirtyNodes;
        const fastPath =
            dirtyNodes !== null && this.canUseFixedStackFastPath(adapter, node, layout);
        const horizontal = layout.direction === 'row';
        const mainAvailable = horizontal ? box.contentWidth : box.contentHeight;
        const crossAvailable = horizontal ? box.contentHeight : box.contentWidth;
        this._layoutDepth++;
        try {
            const flowChildren = this._flowChildrenPool[this._layoutDepth] ?? (this._flowChildrenPool[this._layoutDepth] = []);
            flowChildren.length = 0;
            for (let child = adapter.getFirstChild(node); child !== null; child = adapter.getNextSibling(child)) {
            if (!adapter.isVisible(child)) {
                continue;
            }
            const childLayout = adapter.getLayout(child);
            if (childLayout.position === 'absolute') {
                continue;
            }
            const measured = fastPath && !dirtyNodes!.has(child)
                ? null
                : this.measureNode(
                    adapter,
                    child,
                    horizontal ? Number.POSITIVE_INFINITY : crossAvailable,
                    horizontal ? crossAvailable : Number.POSITIVE_INFINITY
                );
            let width: number;
            let height: number;
            if (measured) {
                width = measured.width;
                height = measured.height;
                const baseMainLength = horizontal ? childLayout.width : childLayout.height;
                const baseCrossLength = horizontal ? childLayout.height : childLayout.width;
                if (baseMainLength.kind === 'px' || baseMainLength.kind === 'percent' || baseMainLength.kind === 'viewport') {
                    const resolved = resolveLength(baseMainLength, mainAvailable, horizontal ? measured.width : measured.height, horizontal ? this.viewportWidth : this.viewportHeight);
                    if (horizontal) {
                        width = resolved;
                    } else {
                        height = resolved;
                    }
                }
                if (baseCrossLength.kind === 'px' || baseCrossLength.kind === 'percent' || baseCrossLength.kind === 'viewport') {
                    const resolved = resolveLength(baseCrossLength, crossAvailable, horizontal ? measured.height : measured.width, horizontal ? this.viewportHeight : this.viewportWidth);
                    if (horizontal) {
                        height = resolved;
                    } else {
                        width = resolved;
                    }
                }
            } else {
                adapter.readBox!(child, this._cachedBoxScratch);
                width = this._cachedBoxScratch.width;
                height = this._cachedBoxScratch.height;
            }
            const baseMainLength = horizontal ? childLayout.width : childLayout.height;
            let measuredChild = this._measuredChildPool.get(child);
            if (!measuredChild) {
                measuredChild = {
                    node: child,
                    layout: childLayout,
                    width: 0,
                    height: 0,
                    margin: childLayout.margin,
                    grow: 0,
                    shrink: 0,
                };
                this._measuredChildPool.set(child, measuredChild);
            } else {
                measuredChild.layout = childLayout;
                measuredChild.margin = childLayout.margin;
            }
            measuredChild.width = width;
            measuredChild.height = height;
            measuredChild.grow = childLayout.grow || (baseMainLength.kind === 'stretch' ? baseMainLength.value : 0);
            measuredChild.shrink = childLayout.shrink;
            flowChildren.push(measuredChild);
        }
        const flexWrap = layout.flexWrap ?? 'no-wrap';
        // Grow/shrink only applies to the single-line (no-wrap) case. When
        // wrapping is enabled, children keep their natural main size so they
        // wrap onto new lines instead of shrinking to fit one line.
        if (flexWrap === 'no-wrap') {
            let totalMain = 0;
            let totalGrow = 0;
            let totalShrink = 0;
            for (let index = 0; index < flowChildren.length; index += 1) {
                const child = flowChildren[index];
                const childMain = horizontal ? child.width : child.height;
                const outerMain = horizontal
                    ? childMain + child.margin.left + child.margin.right
                    : childMain + child.margin.top + child.margin.bottom;
                totalMain += outerMain;
                if (index > 0) {
                    totalMain += layout.gap;
                }
                totalGrow += child.grow;
                totalShrink += child.shrink;
            }
            const remaining = mainAvailable - totalMain;
            if (remaining > 0 && totalGrow > 0) {
                for (const child of flowChildren) {
                    const delta = (remaining * child.grow) / totalGrow;
                    if (horizontal) {
                        child.width += delta;
                    } else {
                        child.height += delta;
                    }
                }
            } else if (remaining < 0 && totalShrink > 0) {
                const deficit = Math.abs(remaining);
                for (const child of flowChildren) {
                    const delta = (deficit * child.shrink) / totalShrink;
                    if (horizontal) {
                        child.width = Math.max(0, child.width - delta);
                    } else {
                        child.height = Math.max(0, child.height - delta);
                    }
                }
            }
        }
        const lines = this._linePool[this._layoutDepth] ?? (this._linePool[this._layoutDepth] = []);
        let lineCount = 0;
        const nextLine = (): MeasuredChild<TNode>[] => {
            let line = lines[lineCount];
            if (!line) {
                line = [];
                lines[lineCount] = line;
            }
            line.length = 0;
            lineCount += 1;
            return line;
        };
        if (flexWrap === 'no-wrap') {
            lines[lineCount++] = flowChildren;
        } else {
            let currentLine = nextLine();
            let currentMain = 0;
            for (const child of flowChildren) {
                const outerMain = horizontal
                    ? child.width + child.margin.left + child.margin.right
                    : child.height + child.margin.top + child.margin.bottom;
                const needed = currentLine.length > 0 ? outerMain + layout.gap : outerMain;
                if (currentLine.length > 0 && currentMain + needed > mainAvailable) {
                    currentLine = nextLine();
                    currentMain = 0;
                }
                currentLine.push(child);
                currentMain += currentLine.length > 1 ? outerMain + layout.gap : outerMain;
            }
            if (flexWrap === 'wrap-reverse') {
                for (let low = 0, high = lineCount - 1; low < high; low += 1, high -= 1) {
                    const tmp = lines[low]!;
                    lines[low] = lines[high]!;
                    lines[high] = tmp;
                }
            }
        }

        let crossCursor = 0;
        for (let lineIndex = 0; lineIndex < lineCount; lineIndex += 1) {
            const line = lines[lineIndex]!;
            let occupiedMain = 0;
            for (let index = 0; index < line.length; index += 1) {
                const child = line[index];
                occupiedMain += horizontal
                    ? child.width + child.margin.left + child.margin.right
                    : child.height + child.margin.top + child.margin.bottom;
                if (index > 0) {
                    occupiedMain += layout.gap;
                }
            }
            const slack = Math.max(0, mainAvailable - occupiedMain);
            let cursor = 0;
            let gap = layout.gap;
            switch (layout.justifyContent) {
                case 'center':
                    cursor = slack / 2;
                    break;
                case 'end':
                    cursor = slack;
                    break;
                case 'space-between':
                    gap = line.length > 1 ? layout.gap + slack / (line.length - 1) : layout.gap;
                    break;
                case 'space-around':
                    gap = line.length > 0 ? layout.gap + slack / line.length : layout.gap;
                    cursor = gap / 2;
                    break;
                case 'space-evenly':
                    gap = line.length > 0 ? layout.gap + slack / (line.length + 1) : layout.gap;
                    cursor = gap;
                    break;
                default:
                    break;
            }
            // Cross space: the full container cross extent for a single line, or
            // this line's largest child when wrapping.
            let lineCross = 0;
            for (const child of line) {
                const childCross = horizontal
                    ? child.height + child.margin.top + child.margin.bottom
                    : child.width + child.margin.left + child.margin.right;
                lineCross = Math.max(lineCross, childCross);
            }
            const crossSpace = flexWrap === 'no-wrap' ? crossAvailable : lineCross;
            for (const child of line) {
                const crossAlign: AlignMode = child.layout.alignSelf === 'auto' ? layout.alignItems : child.layout.alignSelf;
                if (crossAlign === 'stretch') {
                    if (horizontal) {
                        child.height = Math.max(0, crossSpace - child.margin.top - child.margin.bottom);
                    } else {
                        child.width = Math.max(0, crossSpace - child.margin.left - child.margin.right);
                    }
                }
                const mainStart = cursor + (horizontal ? child.margin.left : child.margin.top);
                const childCrossOuter = horizontal
                    ? child.height + child.margin.top + child.margin.bottom
                    : child.width + child.margin.left + child.margin.right;
                const crossSlack = crossSpace - childCrossOuter;
                const crossOffset = this.resolveCrossOffset(crossAlign, crossSlack);
                const crossBase = crossCursor + (horizontal ? child.margin.top : child.margin.left) + crossOffset;
                const childX = horizontal ? box.contentX + mainStart : box.contentX + crossBase;
                const childY = horizontal ? box.contentY + crossBase : box.contentY + mainStart;
                if (fastPath && !dirtyNodes!.has(child.node)) {
                    const childLayoutInput = child.layout;
                    const scratch = this._cachedBoxScratch;
                    scratch.x = childX;
                    scratch.y = childY;
                    scratch.width = child.width;
                    scratch.height = child.height;
                    scratch.contentX = childX + childLayoutInput.padding.left - childLayoutInput.contentOffsetX;
                    scratch.contentY = childY + childLayoutInput.padding.top - childLayoutInput.contentOffsetY;
                    scratch.contentWidth = Math.max(0, child.width - sumHorizontal(childLayoutInput.padding));
                    scratch.contentHeight = Math.max(0, child.height - sumVertical(childLayoutInput.padding));
                    adapter.setBox(child.node, scratch);
                } else {
                    this.layoutNode(adapter, child.node, childX, childY, child.width, child.height, child.width, child.height);
                }
                cursor = mainStart + (horizontal ? child.width + child.margin.right : child.height + child.margin.bottom) + gap;
            }
            crossCursor += lineCross + layout.gap;
        }
        for (let child = adapter.getFirstChild(node); child !== null; child = adapter.getNextSibling(child)) {
            if (!adapter.isVisible(child)) {
                continue;
            }
            const childLayout = adapter.getLayout(child);
            if (childLayout.position === 'absolute') {
                this.layoutAbsoluteChild(adapter, child, box);
            }
        }
        } finally {
            this._layoutDepth--;
        }
    }

    private layoutOverlayChildren(adapter: LayoutTreeAdapter<TNode>, node: TNode, box: LayoutBox): void {
        const dirtyNodes = this._activeDirtyNodes;
        const fastPath = dirtyNodes !== null && adapter.readBox !== undefined;
        for (let child = adapter.getFirstChild(node); child !== null; child = adapter.getNextSibling(child)) {
            if (!adapter.isVisible(child)) {
                continue;
            }
            const layout = adapter.getLayout(child);
            if (
                fastPath &&
                !dirtyNodes!.has(child) &&
                adapter.getFirstChild(child) === null &&
                isFixedLength(layout.width) &&
                isFixedLength(layout.height) &&
                layout.insetLeft !== undefined &&
                layout.insetTop !== undefined &&
                isFixedLength(layout.insetLeft) &&
                isFixedLength(layout.insetTop) &&
                !layout.anchor.stretch &&
                layout.aspectRatio <= 0
            ) {
                const scratch = this._cachedBoxScratch;
                adapter.readBox!(child, scratch);
                const width = resolveLength(layout.width, box.contentWidth, scratch.width, this.viewportWidth);
                const height = resolveLength(layout.height, box.contentHeight, scratch.height, this.viewportHeight);
                const x = box.contentX + resolveLength(layout.insetLeft, box.contentWidth, 0, this.viewportWidth) + layout.margin.left;
                const y = box.contentY + resolveLength(layout.insetTop, box.contentHeight, 0, this.viewportHeight) + layout.margin.top;
                scratch.x = x;
                scratch.y = y;
                scratch.width = width;
                scratch.height = height;
                scratch.contentX = x + layout.padding.left - layout.contentOffsetX;
                scratch.contentY = y + layout.padding.top - layout.contentOffsetY;
                scratch.contentWidth = Math.max(0, width - sumHorizontal(layout.padding));
                scratch.contentHeight = Math.max(0, height - sumVertical(layout.padding));
                adapter.setBox(child, scratch);
                continue;
            }
            this.layoutAbsoluteChild(adapter, child, box);
        }
    }

    private layoutAbsoluteChild(adapter: LayoutTreeAdapter<TNode>, node: TNode, box: LayoutBox): void {
        const layout = adapter.getLayout(node);
        const measured = this.measureNode(adapter, node, box.contentWidth, box.contentHeight);
        let left = layout.insetLeft
            ? resolveLength(layout.insetLeft, box.contentWidth, 0, this.viewportWidth)
            : null;
        let right = layout.insetRight
            ? resolveLength(layout.insetRight, box.contentWidth, 0, this.viewportWidth)
            : null;
        let top = layout.insetTop
            ? resolveLength(layout.insetTop, box.contentHeight, 0, this.viewportHeight)
            : null;
        let bottom = layout.insetBottom
            ? resolveLength(layout.insetBottom, box.contentHeight, 0, this.viewportHeight)
            : null;
        if (layout.anchor.stretch) {
            left ??= 0;
            right ??= 0;
            top ??= 0;
            bottom ??= 0;
        }
        let width = resolveLength(layout.width, box.contentWidth, measured.width, this.viewportWidth);
        let height = resolveLength(layout.height, box.contentHeight, measured.height, this.viewportHeight);
        if (left !== null && right !== null && (layout.width.kind === 'auto' || layout.width.kind === 'content' || layout.width.kind === 'stretch')) {
            width = Math.max(0, box.contentWidth - left - right - layout.margin.left - layout.margin.right);
        }
        if (top !== null && bottom !== null && (layout.height.kind === 'auto' || layout.height.kind === 'content' || layout.height.kind === 'stretch')) {
            height = Math.max(0, box.contentHeight - top - bottom - layout.margin.top - layout.margin.bottom);
        }
        const anchor = layout.anchor;
        const stretchX = anchor.maxX > anchor.x;
        const stretchY = anchor.maxY > anchor.y;

        let x: number;
        if (left !== null) {
            x = box.contentX + left + layout.margin.left;
        } else if (right !== null) {
            x = box.contentX + box.contentWidth - right - width - layout.margin.right;
        } else if (stretchX) {
            // Unity-style stretch: fill the region between the min/max anchors,
            // using offsetX as a symmetric inset from both anchor edges.
            const anchorLeft = box.contentX + box.contentWidth * anchor.x;
            const anchorRight = box.contentX + box.contentWidth * anchor.maxX;
            const inset = Math.abs(anchor.offsetX);
            x = anchorLeft + inset + layout.margin.left;
            width = Math.max(0, anchorRight - anchorLeft - inset * 2 - layout.margin.left - layout.margin.right);
        } else {
            x = box.contentX + box.contentWidth * anchor.x + anchor.offsetX - width * anchor.pivotX;
        }

        let y: number;
        if (top !== null) {
            y = box.contentY + top + layout.margin.top;
        } else if (bottom !== null) {
            y = box.contentY + box.contentHeight - bottom - height - layout.margin.bottom;
        } else if (stretchY) {
            const anchorTop = box.contentY + box.contentHeight * anchor.y;
            const anchorBottom = box.contentY + box.contentHeight * anchor.maxY;
            const inset = Math.abs(anchor.offsetY);
            y = anchorTop + inset + layout.margin.top;
            height = Math.max(0, anchorBottom - anchorTop - inset * 2 - layout.margin.top - layout.margin.bottom);
        } else {
            y = box.contentY + box.contentHeight * anchor.y + anchor.offsetY - height * anchor.pivotY;
        }
        this.layoutNode(adapter, node, x, y, width, height, width, height);
    }

    private resolveCrossOffset(align: AlignMode, slack: number): number {
        switch (align) {
            case 'center':
                return Math.max(0, slack / 2);
            case 'end':
                return Math.max(0, slack);
            default:
                return 0;
        }
    }
}

export type {
    Anchor,
    CornerRadii,
    EdgeInsets,
    LayoutBox,
    ReadonlyColor,
    ResolvedLayout,
    ResolvedLength,
    SizeLike,
    WidgetLayoutInput,
} from './types';
