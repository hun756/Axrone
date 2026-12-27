import type {
    WidgetId,
    LayoutBox,
    RenderCommand,
    QuadRenderCommand,
    StrokeRenderCommand,
    TextRenderCommand,
    ImageRenderCommand,
    CustomRenderCommand,
    UIFrame,
    UIFrameMetrics,
    TextLayoutResult,
    ResolvedWidgetStyle,
    ResolvedWidgetImage,
    ResolvedTextBlock,
    ResolvedFocusPolicy,
    ResolvedLayout,
} from '../types';
import type { WidgetController } from '../widget';
import type { UIRuntime } from '../runtime';
import { NodeFlag } from './node-flags';
import {
    buildCaretCommand,
    buildLineDecorationCommands,
    buildSelectionCommands,
    resolveImageCommand,
} from './runtime-frame';
import {
    TRANSPARENT,
    intersectRect,
} from './internals';

/**
 * Adapter interface providing the RenderCommandBuilder access to UIRuntime's
 * SoA arrays and helper methods without circular imports.
 */
export interface RenderCommandBuilderHost<TPayload = unknown> {
    readonly flags: Uint32Array;
    readonly parent: Int32Array;
    readonly firstChild: Int32Array;
    readonly nextSibling: Int32Array;
    readonly sequence: Uint32Array;
    readonly boxX: Float32Array;
    readonly boxY: Float32Array;
    readonly boxWidth: Float32Array;
    readonly boxHeight: Float32Array;
    readonly contentX: Float32Array;
    readonly contentY: Float32Array;
    readonly contentWidth: Float32Array;
    readonly contentHeight: Float32Array;
    readonly translateX: readonly number[];
    readonly translateY: readonly number[];
    readonly boxRevision: Uint32Array;
    readonly renderStructureRevision: number;
    readonly dirtyBoxWidgets: number[];
    readonly styles: Array<ResolvedWidgetStyle | null>;
    readonly layouts: Array<ResolvedLayout | null>;
    readonly images: Array<ResolvedWidgetImage | null>;
    readonly texts: Array<ResolvedTextBlock | null>;
    readonly focuses: Array<ResolvedFocusPolicy | null>;
    readonly records: Array<{ controller: string | null; props: Record<string, unknown> } | null>;
    readonly states: unknown[];
    readonly rootId: WidgetId;
    readonly viewportWidth: number;
    readonly viewportHeight: number;
    readonly lastLayoutPasses: number;
    isVisible(index: number): boolean;
    readBox(index: number): LayoutBox;
    resolveTextLayoutForRender(index: number): TextLayoutResult | null;
    resolveControllerCached(controllerName: string | null): WidgetController<any, any, any> | null;
    getFocused(): WidgetId | null;
    getWidgetCount(): number;
    getRuntime(): UIRuntime<TPayload>;
}

interface CachedQuadEntry {
    style: ResolvedWidgetStyle;
    boxRevision: number;
    zIndex: number;
    clipKey: string | null;
    command: QuadRenderCommand;
}

/**
 * Builds render commands from the widget tree.
 *
 * Responsibilities:
 * - Traverse the widget tree and emit render commands (quad, stroke, text, image, custom)
 * - Sort commands by z-index and sequence
 * - Emit focus-ring overlay
 * - Compute frame metrics
 */
export class RenderCommandBuilder<TPayload = unknown> {
    /**
     * Reusable quad commands keyed by widget index. In a large UI with a small
     * dirty subset per frame, most widgets' box + style are unchanged, so this
     * avoids re-allocating thousands of quad command objects every commit.
     */
    private readonly _quadCache: Array<CachedQuadEntry | null> = [];
    private _quadCommandSlot: Int32Array = new Int32Array(0);
    private _simpleQuadOnly = false;
    private _lastStructureRevision = -1;
    private _lastFocused: WidgetId | null = null;
    private _lastViewportWidth = -1;
    private _lastViewportHeight = -1;
    private _lastCommands: RenderCommand<TPayload>[] | null = null;
    private _lastMetrics: UIFrameMetrics | null = null;

    /**
     * Builds the render frame by traversing the widget tree and collecting commands.
     */
    build(host: RenderCommandBuilderHost<TPayload>): UIFrame<TPayload> {
        const focusedWidget = host.getFocused();
        const dirtyBoxes = host.dirtyBoxWidgets;

        // Incremental geometry-only fast path: when tree structure, visibility,
        // zIndex, styles, focus, and viewport are unchanged and all emitted
        // commands are unclipped quads, update only the dirty widgets' slots
        // without walking the full tree or re-sorting commands.
        if (
            this._simpleQuadOnly &&
            this._lastCommands !== null &&
            this._lastMetrics !== null &&
            this._lastStructureRevision === host.renderStructureRevision &&
            this._lastFocused === focusedWidget &&
            this._lastViewportWidth === host.viewportWidth &&
            this._lastViewportHeight === host.viewportHeight
        ) {
            const commands = this._lastCommands.slice();
            const boxX = host.boxX;
            const boxY = host.boxY;
            const boxWidth = host.boxWidth;
            const boxHeight = host.boxHeight;
            const translateX = host.translateX;
            const translateY = host.translateY;
            const boxRevision = host.boxRevision;
            const slots = this._quadCommandSlot;

            for (let i = 0, len = dirtyBoxes.length; i < len; i += 1) {
                const idx = dirtyBoxes[i]!;
                if (idx >= slots.length) {
                    continue;
                }
                const slot = slots[idx]!;
                if (slot < 0) {
                    continue;
                }
                const cached = this._quadCache[idx];
                const rev = boxRevision[idx]!;
                if (!cached || cached.boxRevision === rev) {
                    continue;
                }
                const prev = cached.command;
                const quad: QuadRenderCommand = {
                    kind: 'quad',
                    widget: prev.widget,
                    x: boxX[idx]! + translateX[idx]!,
                    y: boxY[idx]! + translateY[idx]!,
                    width: boxWidth[idx]!,
                    height: boxHeight[idx]!,
                    zIndex: prev.zIndex,
                    color: prev.color,
                    borderColor: prev.borderColor,
                    borderWidth: prev.borderWidth,
                    radius: prev.radius,
                    opacity: prev.opacity,
                    clip: null,
                };
                cached.boxRevision = rev;
                cached.command = quad;
                commands[slot] = quad;
            }
            dirtyBoxes.length = 0;
            this._lastCommands = commands;
            const prevMetrics = this._lastMetrics;
            const metrics: UIFrameMetrics =
                prevMetrics.layoutPasses === host.lastLayoutPasses
                    ? prevMetrics
                    : { ...prevMetrics, layoutPasses: host.lastLayoutPasses };
            this._lastMetrics = metrics;
            return {
                viewportWidth: host.viewportWidth,
                viewportHeight: host.viewportHeight,
                commands,
                metrics,
            };
        }

        const commands: RenderCommand<TPayload>[] = [];
        let visibleWidgetCount = 0;
        let textCommandCount = 0;
        let imageCommandCount = 0;
        let strokeCommandCount = 0;
        let customCommandCount = 0;
        let glyphCount = 0;
        let monotonicOrder = true;
        let simpleQuadOnly = focusedWidget === null;
        let lastZIndex = -Number.MAX_VALUE;
        let lastSequence = -1;

        const boxX = host.boxX;
        const boxY = host.boxY;
        const boxWidth = host.boxWidth;
        const boxHeight = host.boxHeight;
        const contentX = host.contentX;
        const contentY = host.contentY;
        const contentWidth = host.contentWidth;
        const contentHeight = host.contentHeight;
        const translateX = host.translateX;
        const translateY = host.translateY;
        const boxRevision = host.boxRevision;
        const flags = host.flags;
        const sequenceArr = host.sequence;
        const styles = host.styles;
        const layouts = host.layouts;
        const images = host.images;
        const texts = host.texts;
        const records = host.records;
        const firstChild = host.firstChild;
        const nextSibling = host.nextSibling;

        const pushCommand = (command: RenderCommand<TPayload>): void => {
            const zIndex = command.zIndex;
            const sequence = sequenceArr[command.widget as number] ?? 0;
            if (zIndex < lastZIndex || (zIndex === lastZIndex && sequence < lastSequence)) {
                monotonicOrder = false;
            }
            lastZIndex = zIndex;
            lastSequence = sequence;
            commands.push(command);
        };
        const clipKeyOf = (clip: LayoutBox | null): string | null =>
            clip === null ? null : `${clip.x},${clip.y},${clip.width},${clip.height}`;

        const visit = (index: number, clip: LayoutBox | null): void => {
            if ((flags[index]! & NodeFlag.Visible) === 0) {
                return;
            }
            visibleWidgetCount += 1;
            const style = styles[index]!;
            const tx = translateX[index]!;
            const ty = translateY[index]!;
            const x = boxX[index]! + tx;
            const y = boxY[index]! + ty;
            const width = boxWidth[index]!;
            const height = boxHeight[index]!;

            let box: LayoutBox | null = null;
            const getBox = (): LayoutBox => {
                if (box === null) {
                    box = {
                        x,
                        y,
                        width,
                        height,
                        contentX: contentX[index]! + tx,
                        contentY: contentY[index]! + ty,
                        contentWidth: contentWidth[index]!,
                        contentHeight: contentHeight[index]!,
                    };
                }
                return box;
            };

            let nextClip = clip;
            if (style.clip) {
                simpleQuadOnly = false;
                nextClip = intersectRect(clip, getBox());
                if (nextClip === null) {
                    return;
                }
            }
            const zIndex = layouts[index]!.zIndex;
            const clipKey = nextClip === null ? null : clipKeyOf(nextClip);
            if (style.background.a > 0 || (style.borderWidth > 0 && style.borderColor.a > 0)) {
                const rev = boxRevision[index]!;
                const cached = this._quadCache[index];
                if (
                    cached &&
                    cached.boxRevision === rev &&
                    cached.style === style &&
                    cached.zIndex === zIndex &&
                    cached.clipKey === clipKey
                ) {
                    pushCommand(cached.command);
                } else {
                    const quad: QuadRenderCommand = {
                        kind: 'quad',
                        widget: index as WidgetId,
                        x,
                        y,
                        width,
                        height,
                        zIndex,
                        color: style.background,
                        borderColor: style.borderColor,
                        borderWidth: style.borderWidth,
                        radius: style.radius,
                        opacity: style.opacity,
                        clip: nextClip,
                    };
                    if (cached) {
                        cached.style = style;
                        cached.boxRevision = rev;
                        cached.zIndex = zIndex;
                        cached.clipKey = clipKey;
                        cached.command = quad;
                    } else {
                        this._quadCache[index] = {
                            style,
                            boxRevision: rev,
                            zIndex,
                            clipKey,
                            command: quad,
                        };
                    }
                    pushCommand(quad);
                }
            }
            if (style.strokes.length > 0) {
                simpleQuadOnly = false;
                const stroke: StrokeRenderCommand = {
                    kind: 'stroke',
                    widget: index as WidgetId,
                    x,
                    y,
                    width,
                    height,
                    zIndex,
                    opacity: style.opacity,
                    clip: nextClip,
                    strokes: style.strokes,
                };
                strokeCommandCount += 1;
                pushCommand(stroke);
            }
            const image = images[index];
            if (image) {
                simpleQuadOnly = false;
                const imageCommand = resolveImageCommand(index, getBox(), image, style, nextClip, zIndex);
                if (imageCommand) {
                    imageCommandCount += 1;
                    pushCommand(imageCommand);
                }
            }
            if (texts[index] !== null) {
                const textLayout = host.resolveTextLayoutForRender(index);
                if (textLayout) {
                    simpleQuadOnly = false;
                    const textBox = getBox();
                    const textStyle = texts[index]!;
                    if (textStyle.selectionColor.a > 0) {
                        for (const quad of buildSelectionCommands(index, textBox, textStyle, textLayout, nextClip, zIndex, style.opacity)) {
                            commands.push(quad);
                        }
                    }
                    if (textLayout.glyphs.length > 0) {
                        if (textStyle.shadowColor.a > 0 && (textStyle.shadowOffsetX !== 0 || textStyle.shadowOffsetY !== 0)) {
                            const shadowCommand: TextRenderCommand = {
                                kind: 'text',
                                widget: index as WidgetId,
                                x: textBox.contentX + textStyle.shadowOffsetX,
                                y: textBox.contentY + textStyle.shadowOffsetY,
                                zIndex,
                                color: textStyle.shadowColor,
                                outlineColor: TRANSPARENT,
                                outlineWidth: 0,
                                edgeSoftness: textStyle.edgeSoftness,
                                opacity: style.opacity,
                                clip: nextClip,
                                layout: textLayout,
                            };
                            textCommandCount += 1;
                            glyphCount += textLayout.glyphs.length;
                            pushCommand(shadowCommand);
                        }
                        for (const quad of buildLineDecorationCommands(index, textBox, textStyle, textLayout, nextClip, zIndex, style.opacity)) {
                            commands.push(quad);
                        }
                        const textCommand: TextRenderCommand = {
                            kind: 'text',
                            widget: index as WidgetId,
                            x: textBox.contentX,
                            y: textBox.contentY,
                            zIndex,
                            color: textStyle.color,
                            outlineColor: textStyle.outlineColor,
                            outlineWidth: textStyle.outlineWidth,
                            edgeSoftness: textStyle.edgeSoftness,
                            opacity: style.opacity,
                            clip: nextClip,
                            layout: textLayout,
                        };
                        textCommandCount += 1;
                        glyphCount += textLayout.glyphs.length;
                        pushCommand(textCommand);
                    }
                    const caretCommand = buildCaretCommand(index, textBox, textStyle, textLayout, nextClip, zIndex, style.opacity);
                    if (caretCommand) {
                        pushCommand(caretCommand);
                    }
                }
            }
            const record = records[index]!;
            if (record.controller !== null) {
                const controller = host.resolveControllerCached(record.controller);
                if (controller?.render) {
                    simpleQuadOnly = false;
                    controller.render({
                        runtime: host.getRuntime(),
                        widget: index as WidgetId,
                        props: record.props,
                        state: host.states[index],
                        push: (payload: TPayload) => {
                            const command: CustomRenderCommand<TPayload> = {
                                kind: 'custom',
                                widget: index as WidgetId,
                                zIndex,
                                clip: nextClip,
                                payload,
                            };
                            customCommandCount += 1;
                            pushCommand(command);
                        },
                    });
                }
            }
            for (let child = firstChild[index]!; child !== 0; child = nextSibling[child]!) {
                visit(child, nextClip);
            }
        };
        visit(host.rootId, null);
        if (!monotonicOrder) {
            commands.sort((left, right) => {
                if (left.zIndex !== right.zIndex) {
                    return left.zIndex - right.zIndex;
                }
                return sequenceArr[left.widget as number]! - sequenceArr[right.widget as number]!;
            });
        }

        // ── Focus ring overlay ──────────────────────────────────────────────
        if (focusedWidget !== null) {
            const focusIndex = focusedWidget as number;
            const focusPolicy = host.focuses[focusIndex];
            if (focusPolicy && (flags[focusIndex]! & NodeFlag.Allocated) !== 0) {
                const focusBox = host.readBox(focusIndex);
                const ringOffset = focusPolicy.ringOffset;
                const ringWidth = focusPolicy.ringWidth;
                const ringColor = focusPolicy.ringColor;

                // Compute the parent clip by walking up the ancestor chain.
                let parentClip: LayoutBox | null = null;
                for (let ancestor = host.parent[focusIndex]!; ancestor !== 0; ancestor = host.parent[ancestor]!) {
                    if ((flags[ancestor]! & NodeFlag.Visible) === 0) {
                        continue;
                    }
                    const ancestorStyle = styles[ancestor];
                    if (ancestorStyle && ancestorStyle.clip) {
                        const ancestorBox = host.readBox(ancestor);
                        parentClip = parentClip === null ? ancestorBox : intersectRect(parentClip, ancestorBox);
                        if (parentClip === null) {
                            break;
                        }
                    }
                }

                const focusStyle = styles[focusIndex];
                const baseRadius = focusStyle?.radius ?? { topLeft: 0, topRight: 0, bottomRight: 0, bottomLeft: 0 };
                const ringExpansion = ringOffset + ringWidth;

                const focusRingQuad: QuadRenderCommand = {
                    kind: 'quad',
                    widget: focusIndex as WidgetId,
                    x: focusBox.x - ringExpansion,
                    y: focusBox.y - ringExpansion,
                    width: focusBox.width + ringExpansion * 2,
                    height: focusBox.height + ringExpansion * 2,
                    zIndex: Number.MAX_SAFE_INTEGER,
                    color: TRANSPARENT,
                    borderColor: ringColor,
                    borderWidth: ringWidth,
                    radius: {
                        topLeft: baseRadius.topLeft + ringExpansion,
                        topRight: baseRadius.topRight + ringExpansion,
                        bottomRight: baseRadius.bottomRight + ringExpansion,
                        bottomLeft: baseRadius.bottomLeft + ringExpansion,
                    },
                    opacity: 1,
                    clip: parentClip,
                };
                commands.push(focusRingQuad);
            }
        }

        const metrics: UIFrameMetrics = {
            widgetCount: host.getWidgetCount(),
            visibleWidgetCount,
            renderCount: commands.length,
            customCommandCount,
            imageCommandCount,
            textCommandCount,
            strokeCommandCount,
            glyphCount,
            layoutPasses: host.lastLayoutPasses,
        };

        dirtyBoxes.length = 0;
        this._simpleQuadOnly = simpleQuadOnly;
        if (simpleQuadOnly) {
            const capacity = boxRevision.length;
            if (this._quadCommandSlot.length < capacity) {
                this._quadCommandSlot = new Int32Array(capacity);
            }
            this._quadCommandSlot.fill(-1);
            for (let i = 0, len = commands.length; i < len; i += 1) {
                this._quadCommandSlot[commands[i]!.widget as number] = i;
            }
            this._lastStructureRevision = host.renderStructureRevision;
            this._lastFocused = focusedWidget;
            this._lastViewportWidth = host.viewportWidth;
            this._lastViewportHeight = host.viewportHeight;
            this._lastCommands = commands;
            this._lastMetrics = metrics;
        } else {
            this._lastCommands = null;
            this._lastMetrics = null;
        }

        return {
            viewportWidth: host.viewportWidth,
            viewportHeight: host.viewportHeight,
            commands,
            metrics,
        };
    }
}
