import { Transform, type Entity } from '@axrone/ecs-runtime';
import { Rect } from '@axrone/numeric';
import { transformPoint2D } from '@axrone/render-core';
import {
    RENDER_2D_SPRITE_VERTEX_STRIDE,
    Render2DSpriteBatchBuilder,
    isRender2DSpriteUniformNames,
    type Render2DRectLike,
    type Render2DSpriteMask,
    type Render2DSpriteBatchBuildResult,
    type Render2DSpriteBatchRange,
    type Render2DSpriteSource,
    type Render2DSpriteSubmission,
} from '@axrone/render-2d';
import type { SceneCameraFrameState } from '../camera-frame-state';
import { SpriteMask } from '../components/sprite-mask';
import { SpriteRenderer } from '../components/sprite-renderer';
import { SceneMeshError } from '../errors';
import { resolveSceneMaterialPass, resolveSceneSpriteMaterialBinding } from '../material-registry';
import { SceneDirectGlPassGuard } from './internal/render-state-guard';
import type { SceneMaterialTextureUniformSetter } from '../material-texture-binder';
import { createRenderCacheCameraKey } from './render-cache-key';
import type { SceneRenderFrameState } from './render-frame-state';
import type { SceneRenderPassResource } from './render-pass-registry';
import type { SceneRenderStateApplier } from './render-state-applier';
import type { SceneResourceRuntime } from '../scene-resource-runtime';
import { SceneShaderFactory } from '../scene-shader-factory';
import type { SceneShaderResource } from '../shader-registry';
import { createSprite2DShaderDefinition } from '../sprite-2d-shader';
import { SceneSpriteRenderItemCollector } from './sprite-render-item-collector';
import {
    SpriteInstancedRenderer,
    type SpriteInstancedBatchRange,
} from './sprite-instanced-renderer';
import { SpriteInstanceBufferRenderer } from './sprite-instance-buffer-renderer';
import { SceneSpriteInstanceRegistry } from './sprite-instance-registry';
import type { SceneUniformWriteTarget } from '../uniform-writer';

const MIN_CLIP_W = 1e-6;

/**
 * The general sprite batch builder splits at 2048 quads per batch. Below that
 * entity count the cached batch path is already a single draw, so the derived
 * instance registry only engages once a pass would otherwise split batches or
 * where per-frame submission churn dominates. Small scenes keep their existing
 * behaviour (and draw statistics) untouched.
 */
const DIRECT_INSTANCE_MIN_ACTORS = 256;
const EMPTY_WARNINGS: readonly string[] = Object.freeze([]);

const projectWorldPoint = (
    matrix: ArrayLike<number>,
    worldX: number,
    worldY: number,
    worldZ: number,
    viewportWidth: number,
    viewportHeight: number,
    out: Float32Array
): Float32Array => {
    const clipX =
        (matrix[0] ?? 0) * worldX +
        (matrix[1] ?? 0) * worldY +
        (matrix[2] ?? 0) * worldZ +
        (matrix[3] ?? 0);
    const clipY =
        (matrix[4] ?? 0) * worldX +
        (matrix[5] ?? 0) * worldY +
        (matrix[6] ?? 0) * worldZ +
        (matrix[7] ?? 0);
    const clipW =
        (matrix[12] ?? 0) * worldX +
        (matrix[13] ?? 0) * worldY +
        (matrix[14] ?? 0) * worldZ +
        (matrix[15] ?? 0);

    if (!Number.isFinite(clipW) || Math.abs(clipW) <= MIN_CLIP_W) {
        out[0] = NaN;
        out[1] = NaN;
        return out;
    }

    const ndcX = clipX / clipW;
    const ndcY = clipY / clipW;
    out[0] = (ndcX * 0.5 + 0.5) * viewportWidth;
    out[1] = (ndcY * 0.5 + 0.5) * viewportHeight;
    return out;
};

interface SceneResolvedSpriteMaskState {
    readonly clipRect: Render2DRectLike | null;
    readonly mask: Render2DSpriteMask | null;
}

/**
 * Snapshot of a built sprite pass. The builder reuses its result object and
 * scratch buffers across calls, so a cache entry must own its batch ranges
 * and never retain the builder's `Render2DSpriteBatchBuildResult`.
 */
interface SceneSpriteMaskCacheSignature {
    readonly entity: Entity;
    readonly mask: SpriteMask;
    readonly transform: Transform;
    readonly entityRevision: number;
    readonly transformRevision: number;
    readonly maskRevision: number;
}

interface SceneSpriteBatchCacheEntry {
    readonly entities: readonly Entity[];
    readonly entityRevisions: Uint32Array;
    readonly transformRevisions: Uint32Array;
    readonly rendererRevisions: Uint32Array;
    /**
     * Index-aligned component references. `entity.revision` changes whenever the
     * component set changes, so a matched entity revision guarantees these refs
     * are still attached to the same entity.
     */
    readonly transformRefs: (Transform | null)[];
    readonly rendererRefs: (SpriteRenderer | null)[];
    readonly registeredEntityCount: number;
    readonly cameraKey: string;
    readonly viewportWidth: number;
    readonly viewportHeight: number;
    readonly budgetTotal: number;
    readonly budgetRemaining: number;
    readonly renderableEntityCount: number;
    readonly maskSignatures: readonly SceneSpriteMaskCacheSignature[];
    readonly batches: Render2DSpriteBatchRange[];
    readonly indexType: number;
    readonly rendererIds: string[];
    readonly stats: SceneSpriteBatchRuntimeRenderStats;
    readonly hitStats: SceneSpriteBatchRuntimeRenderStats;
    /** False when mask state could not be captured for safe replay. */
    readonly safe: boolean;
}

export interface SceneSpriteBatchRuntimeOptions {
    readonly gl: WebGL2RenderingContext;
    readonly resources: SceneResourceRuntime;
    readonly renderStateApplier: Pick<
        SceneRenderStateApplier,
        'apply' | 'reset' | 'resolvePrimitiveMode' | 'resolvePrimitiveTopology'
    >;
    readonly uniformWriter: SceneUniformWriteTarget;
    readonly materialTextureBinder: Pick<
        import('../material-texture-binder').SceneMaterialTextureBinder,
        'bind' | 'unbind'
    >;
    readonly textureUniformSetter: SceneMaterialTextureUniformSetter;
    readonly stateCache?: import('@axrone/render-webgl2').IGLStateCache;
    /**
     * Replays unchanged sprite passes from a cached build instead of
     * re-collecting, re-building and re-uploading every frame. Defaults to
     * enabled; disabled passes fall back to the full rebuild path.
     */
    readonly enableBatchCache?: boolean;
}

export interface SceneSpriteBatchRuntimeRenderParams {
    readonly entities: readonly Entity[];
    readonly cameraFrame: SceneCameraFrameState;
    readonly renderPass: SceneRenderPassResource;
    readonly frameState: SceneRenderFrameState;
    readonly viewportWidth: number;
    readonly viewportHeight: number;
    readonly transparentBudget?: SceneSpriteBatchRuntimeTransparentBudget;
}

export interface SceneSpriteBatchRuntimeTransparentBudget {
    readonly total: number;
    readonly remaining: number;
}

export interface SceneSpriteBatchRuntimeRenderStats {
    readonly drawnSpriteCount: number;
    readonly spriteBatchCount: number;
    readonly skippedSpriteCount: number;
    readonly warnings: readonly string[];
    /** True when the draw was replayed from the cached batch build. */
    readonly cacheHit?: boolean;
}

export class SceneSpriteBatchRuntime {
    private static readonly _EMPTY_STATS: SceneSpriteBatchRuntimeRenderStats = Object.freeze({
        drawnSpriteCount: 0,
        spriteBatchCount: 0,
        skippedSpriteCount: 0,
        warnings: Object.freeze([]) as readonly string[],
        cacheHit: false,
    });

    private readonly _collector = new SceneSpriteRenderItemCollector();
    private readonly _builder = new Render2DSpriteBatchBuilder();
    private readonly _shaderFactory: SceneShaderFactory;
    private readonly _guard: SceneDirectGlPassGuard;
    private readonly _submissions: Render2DSpriteSubmission[] = [];
    private readonly _submissionRendererIds: string[] = [];
    private readonly _batchCache = new Map<string, SceneSpriteBatchCacheEntry>();
    private readonly _missStreak = new Map<string, number>();
    private _instancedRenderer: SpriteInstancedRenderer | null = null;
    private _instancedUnavailable = false;
    private _instanceBufferRenderer: SpriteInstanceBufferRenderer | null = null;
    private _directInstanceUnavailable = false;
    private _textureSlotBudget = -1;
    private readonly _instanceRegistries = new Map<string, SceneSpriteInstanceRegistry>();
    private readonly _replayWarnings: string[] = [];
    private readonly _cacheEnabled: boolean;
    private readonly _worldPointScratch = new Float32Array(3);
    private readonly _screenPointScratch = new Float32Array(2);
    private _cachedBufferOwner: SceneSpriteBatchCacheEntry | null = null;
    private _defaultShader: SceneShaderResource | null = null;
    private _vertexArray: WebGLVertexArrayObject | null = null;
    private _vertexBuffer: WebGLBuffer | null = null;
    private _vertexBufferSize = 0;
    private _indexBuffer: WebGLBuffer | null = null;
    private _indexBufferSize = 0;
    private _attributesConfigured = false;
    private _scissorEnabled = false;
    private _activeClipRect: Render2DRectLike | null = null;
    private _activeMask: Render2DSpriteMask | null = null;
    /**
     * Per-frame cache of projected mask states. A mask's clip rect and shader
     * mask state depend only on its own transform/mask revisions and the camera
     * frame, not on the 5,000+ sprites under it. Without this, a masked pass
     * projects the same 8 masks thousands of times and clones a 16-float
     * inverse matrix for every sprite.
     */
    private _maskProjectionKey: string | null = null;
    private readonly _maskProjectionCache = new Map<
        Entity,
        {
            entityRevision: number;
            transformRevision: number;
            maskRevision: number;
            clipRect: Render2DRectLike | null;
            shapeMask: Render2DSpriteMask | undefined;
        }
    >();
    private _maskFrameId = 0;
    private readonly _emptyMaskState: SceneResolvedSpriteMaskState = { clipRect: null, mask: null };
    private readonly _frameEntityMaskCache = new Map<
        Entity,
        {
            frameId: number;
            entityRevision: number;
            selfMask: SpriteMask | null;
            parent: Entity | undefined;
            state: SceneResolvedSpriteMaskState | null;
        }
    >();
    private readonly _textureSourceCache = new Map<string, Render2DSpriteSource>();
    private readonly _materialSourceCache = new Map<string, Render2DSpriteSource>();
    private readonly _submissionPool: Render2DSpriteSubmission[] = [];
    private readonly _submissionSizePool: Array<{ width: number; height: number }> = [];
    private readonly _groupOrderedSubmissions: Render2DSpriteSubmission[] = [];
    private readonly _groupOrderedRendererIds: string[] = [];
    private readonly _groupByClip = new Map<
        Render2DRectLike | null,
        Map<Render2DSpriteMask | null, number[]>
    >();
    private readonly _groupArrayPool: number[][] = [];
    private readonly _instancedBatches: SpriteInstancedBatchRange[] = [];
    private _maskedFastPassId = '';
    private _maskedFastEntitiesRef: readonly Entity[] | null = null;
    private _maskedFastEntityCount = -1;
    private _maskedFastEligible = false;
    private _maskedFastInstanceData = new Float32Array(0);
    private _maskedFastCount = 0;
    private _maskedFastTransforms: Transform[] = [];
    private _maskedFastRenderers: SpriteRenderer[] = [];
    private _maskedFastSlots = new Int32Array(0);
    private _maskedFastRendererRevs = new Uint32Array(0);
    private _maskedFastBatches: Array<{
        textureId: string;
        clipRect: Render2DRectLike | null;
        mask: Render2DSpriteMask | null;
        start: number;
        count: number;
        maskEntity: Entity;
        maskTransform: Transform;
        maskComponent: SpriteMask;
        maskEntityRev: number;
        maskTransformRev: number;
        maskComponentRev: number;
    }> = [];
    private _maskedFastProjectionKey = '';

    constructor(private readonly _options: SceneSpriteBatchRuntimeOptions) {
        this._cacheEnabled = _options.enableBatchCache !== false;
        this._shaderFactory = new SceneShaderFactory({ gl: _options.gl });
        this._guard = new SceneDirectGlPassGuard({
            gl: _options.gl,
            renderStateApplier: _options.renderStateApplier,
            stateCache: _options.stateCache,
            label: 'sprite-batch',
        });
    }

    render(params: SceneSpriteBatchRuntimeRenderParams): SceneSpriteBatchRuntimeRenderStats {
        if (this._guard.isDisabled) {
            return SceneSpriteBatchRuntime._EMPTY_STATS;
        }

        const passId = params.renderPass.rendererPassId;

        // Derived fast path: homogeneous passes with a stable entity/component
        // graph stream straight into persistent instance buffers and skip the
        // per-frame collect/sort/submission work entirely.
        const direct = this._tryRenderDirectInstances(params, passId);
        if (direct) {
            return direct;
        }

        const maskedDirect = this._tryRenderMaskedDirect(params, passId);
        if (maskedDirect) {
            return maskedDirect;
        }

        let cameraKey = '';
        let budgetTotal = -1;
        let budgetRemaining = -1;

        if (this._cacheEnabled) {
            cameraKey = createRenderCacheCameraKey(params.cameraFrame, {
                width: params.viewportWidth,
                height: params.viewportHeight,
            });
            if (params.transparentBudget) {
                budgetTotal = params.transparentBudget.total;
                budgetRemaining = params.transparentBudget.remaining;
            }

            const cached = this._batchCache.get(passId);
            if (
                cached &&
                this._canReplayCache(
                    cached,
                    params,
                    passId,
                    cameraKey,
                    budgetTotal,
                    budgetRemaining
                )
            ) {
                this._missStreak.delete(passId);
                return this._replayCache(cached, params, passId);
            }
        }

        const missStreak = (this._missStreak.get(passId) ?? 0) + 1;
        this._missStreak.set(passId, missStreak);
        const useInstanced = !this._cacheEnabled || missStreak >= 3;

        const items = this._collector.collect(params.entities, passId, {
            cameraFrustum: params.cameraFrame.camera3D.frustum,
        });
        if (items.length === 0) {
            this._dropCacheEntry(passId);
            return SceneSpriteBatchRuntime._EMPTY_STATS;
        }

        this._submissions.length = 0;
        this._submissionRendererIds.length = 0;
        const warnings: string[] = [];
        let skippedSpriteCount = 0;
        let maskCacheSafe = true;
        let submissionCount = 0;
        this._prepareMaskProjectionCache(
            params.cameraFrame,
            params.viewportWidth,
            params.viewportHeight
        );
        for (let itemIndex = 0, itemLen = items.length; itemIndex < itemLen; itemIndex += 1) {
            const item = items[itemIndex]!;
            const renderer = item.renderer;
            const source = this._resolveSource(renderer);
            if (!source) {
                skippedSpriteCount += 1;
                warnings.push(
                    `sprite '${renderer.id}' skipped: missing material and texture source`
                );
                continue;
            }

            const maskState = this._resolveMaskState(
                item.entity,
                params.cameraFrame,
                params.viewportWidth,
                params.viewportHeight
            );
            if (maskState === null) {
                maskCacheSafe = false;
                skippedSpriteCount += 1;
                warnings.push(`sprite '${renderer.id}' skipped: unresolved mask state`);
                continue;
            }

            params.frameState.markActiveRenderer(renderer.id);
            const renderSize = renderer.getRenderSize();
            const imageType = renderer.getRenderImageType();
            const sliceBorder = imageType === 'sliced' ? renderer.getRenderSliceBorder() : null;
            const sourceSize = renderer.getRenderSourceSize();

            let size = this._submissionSizePool[submissionCount];
            if (!size) {
                size = { width: renderSize.x, height: renderSize.y };
                this._submissionSizePool[submissionCount] = size;
            } else {
                size.width = renderSize.x;
                size.height = renderSize.y;
            }

            let slice: Render2DSpriteSubmission['slice'];
            if (sliceBorder) {
                const invalidSlice =
                    !Number.isFinite(sourceSize.x) ||
                    !Number.isFinite(sourceSize.y) ||
                    sourceSize.x <= 0 ||
                    sourceSize.y <= 0 ||
                    !Number.isFinite(sliceBorder.left) ||
                    !Number.isFinite(sliceBorder.right) ||
                    !Number.isFinite(sliceBorder.top) ||
                    !Number.isFinite(sliceBorder.bottom) ||
                    sliceBorder.left < 0 ||
                    sliceBorder.right < 0 ||
                    sliceBorder.top < 0 ||
                    sliceBorder.bottom < 0 ||
                    sliceBorder.left + sliceBorder.right > sourceSize.x ||
                    sliceBorder.top + sliceBorder.bottom > sourceSize.y;
                if (invalidSlice) {
                    maskCacheSafe = false;
                    skippedSpriteCount += 1;
                    warnings.push(
                        `sprite '${renderer.id}' skipped: slice borders (${sliceBorder.left}/${sliceBorder.right}/${sliceBorder.top}/${sliceBorder.bottom}) must fit inside sourceSize (${sourceSize.x}x${sourceSize.y})`
                    );
                    continue;
                }
                slice = {
                    sourceSize: {
                        width: sourceSize.x,
                        height: sourceSize.y,
                    },
                    border: sliceBorder,
                };
            }

            let tile: Render2DSpriteSubmission['tile'];
            if (imageType === 'tiled') {
                if (
                    !Number.isFinite(sourceSize.x) ||
                    !Number.isFinite(sourceSize.y) ||
                    sourceSize.x <= 0 ||
                    sourceSize.y <= 0
                ) {
                    maskCacheSafe = false;
                    skippedSpriteCount += 1;
                    warnings.push(
                        `sprite '${renderer.id}' skipped: tiled sourceSize (${sourceSize.x}x${sourceSize.y}) must be greater than zero`
                    );
                    continue;
                }
                tile = {
                    tileSize: {
                        width: sourceSize.x,
                        height: sourceSize.y,
                    },
                };
            }

            const fill: Render2DSpriteSubmission['fill'] =
                imageType === 'filled'
                    ? {
                          method: renderer.getRenderFillMethod(),
                          amount: renderer.getRenderFillAmount(),
                          origin: renderer.getRenderFillOrigin(),
                      }
                    : undefined;

            let submission = this._submissionPool[submissionCount] as
                | {
                      source: Render2DSpriteSource;
                      worldMatrix: Render2DSpriteSubmission['worldMatrix'];
                      size: { width: number; height: number };
                      anchor: Render2DSpriteSubmission['anchor'];
                      uvRect: Render2DSpriteSubmission['uvRect'];
                      color: Render2DSpriteSubmission['color'];
                      clipRect: Render2DSpriteSubmission['clipRect'];
                      mask: Render2DSpriteSubmission['mask'];
                      slice: Render2DSpriteSubmission['slice'];
                      tile: Render2DSpriteSubmission['tile'];
                      fill: Render2DSpriteSubmission['fill'];
                      visible: boolean;
                      flipX: boolean;
                      flipY: boolean;
                  }
                | undefined;
            if (!submission) {
                submission = {
                    source,
                    worldMatrix: item.transform.worldMatrix.data,
                    size,
                    anchor: renderer.getRenderAnchor(),
                    uvRect: renderer.getRenderUvRect(),
                    color: renderer.getRenderColor(),
                    clipRect: maskState.clipRect ?? undefined,
                    mask: maskState.mask ?? undefined,
                    slice,
                    tile,
                    fill,
                    visible: renderer.visible,
                    flipX: renderer.flipX,
                    flipY: renderer.flipY,
                };
                this._submissionPool[submissionCount] = submission;
            } else {
                submission.source = source;
                submission.worldMatrix = item.transform.worldMatrix.data;
                submission.size = size;
                submission.anchor = renderer.getRenderAnchor();
                submission.uvRect = renderer.getRenderUvRect();
                submission.color = renderer.getRenderColor();
                submission.clipRect = maskState.clipRect ?? undefined;
                submission.mask = maskState.mask ?? undefined;
                submission.slice = slice;
                submission.tile = tile;
                submission.fill = fill;
                submission.visible = renderer.visible;
                submission.flipX = renderer.flipX;
                submission.flipY = renderer.flipY;
            }
            this._submissions[submissionCount] = submission;
            this._submissionRendererIds[submissionCount] = renderer.id;
            submissionCount += 1;
        }
        this._submissions.length = submissionCount;
        this._submissionRendererIds.length = submissionCount;

        if (params.renderPass.depthTest !== false) {
            this._groupOpaqueMaskedSubmissions();
        }

        if (this._submissions.length === 0) {
            this._dropCacheEntry(passId);
            return Object.freeze({
                drawnSpriteCount: 0,
                spriteBatchCount: 0,
                skippedSpriteCount,
                warnings: Object.freeze(warnings),
                cacheHit: false,
            });
        }

        let allowedSpriteCount = this._submissions.length;

        if (params.transparentBudget && allowedSpriteCount > params.transparentBudget.remaining) {
            allowedSpriteCount = Math.max(0, Math.floor(params.transparentBudget.remaining));
            const budgetSkipped = this._submissions.length - allowedSpriteCount;
            skippedSpriteCount += budgetSkipped;
            if (budgetSkipped > 0) {
                warnings.push(
                    `transparent primitive budget exceeded at ${params.transparentBudget.total}; skipped ${budgetSkipped} sprite submissions`
                );
            }
        }

        if (allowedSpriteCount === 0) {
            this._dropCacheEntry(passId);
            return Object.freeze({
                drawnSpriteCount: 0,
                spriteBatchCount: 0,
                skippedSpriteCount,
                warnings: Object.freeze(warnings),
                cacheHit: false,
            });
        }

        if (useInstanced && allowedSpriteCount > 0) {
            const instancedResult = this._tryDrawInstanced(
                this._submissions,
                allowedSpriteCount,
                params,
                warnings
            );
            if (instancedResult !== null) {
                return Object.freeze({
                    drawnSpriteCount: instancedResult.drawnSpriteCount,
                    spriteBatchCount: instancedResult.spriteBatchCount,
                    skippedSpriteCount,
                    warnings: Object.freeze(warnings),
                    cacheHit: false,
                });
            }
        }

        const failureStats = Object.freeze({
            drawnSpriteCount: 0,
            spriteBatchCount: 0,
            skippedSpriteCount,
            // Copy: the guard body still appends draw warnings to `warnings`.
            warnings: Object.freeze([...warnings]) as readonly string[],
            cacheHit: false,
        });

        return this._guard.run(failureStats, () => {
            this._ensureResources();

            for (let index = 0; index < allowedSpriteCount; index += 1) {
                params.frameState.markActiveRenderer(this._submissionRendererIds[index]!);
            }

            const submissions =
                allowedSpriteCount === this._submissions.length
                    ? this._submissions
                    : this._submissions.slice(0, allowedSpriteCount);

            const buildResult = this._builder.build(submissions);
            if (buildResult.indexCount === 0) {
                this._dropCacheEntry(passId);
                return Object.freeze({
                    drawnSpriteCount: buildResult.spriteCount,
                    spriteBatchCount: buildResult.batches.length,
                    skippedSpriteCount,
                    warnings: Object.freeze(warnings),
                    cacheHit: false,
                });
            }

            const indexType =
                buildResult.indexData instanceof Uint32Array
                    ? this._options.gl.UNSIGNED_INT
                    : this._options.gl.UNSIGNED_SHORT;

            this._upload(buildResult);
            // Fresh data now owns the shared vertex/index buffers.
            this._cachedBufferOwner = null;

            this._options.gl.bindVertexArray(this._vertexArray);
            let drawnBatchCount = 0;
            let failedSpriteCount = 0;
            for (const batch of buildResult.batches) {
                this._applyClipRect(
                    batch.key.clipRect,
                    params.viewportWidth,
                    params.viewportHeight
                );
                const completed = this._drawBatch(batch, indexType, params, warnings);
                if (completed) {
                    drawnBatchCount += 1;
                } else {
                    failedSpriteCount += batch.spriteCount;
                }
            }
            this._options.gl.bindVertexArray(null);
            this._resetClipRect();
            this._resetMaskState();

            const stats = Object.freeze({
                drawnSpriteCount: buildResult.spriteCount - failedSpriteCount,
                spriteBatchCount: drawnBatchCount,
                skippedSpriteCount: skippedSpriteCount + failedSpriteCount,
                warnings: Object.freeze(warnings),
                cacheHit: false,
            });

            // Mask/clip state is captured as component revisions. Failed batches
            // mean a resource vanished mid-draw; those stay on the rebuild path.
            if (this._cacheEnabled && maskCacheSafe && failedSpriteCount === 0) {
                this._storeCacheEntry(
                    passId,
                    params,
                    cameraKey,
                    budgetTotal,
                    budgetRemaining,
                    buildResult,
                    indexType,
                    stats
                );
            } else {
                // Drop stale signatures/component refs for this pass.
                this._dropCacheEntry(passId);
            }

            return stats;
        });
    }

    clear(): void {
        this._instancedRenderer?.clear();
        this._instancedRenderer = null;
        this._instancedUnavailable = false;

        this._instanceBufferRenderer?.clear();
        this._instanceBufferRenderer = null;
        this._directInstanceUnavailable = false;
        this._instanceRegistries.clear();

        if (this._defaultShader) {
            this._shaderFactory.delete(this._defaultShader);
            this._defaultShader = null;
        }

        if (this._vertexArray) {
            this._options.gl.deleteVertexArray(this._vertexArray);
            this._vertexArray = null;
        }

        if (this._vertexBuffer) {
            this._options.gl.deleteBuffer(this._vertexBuffer);
            this._vertexBuffer = null;
        }

        if (this._indexBuffer) {
            this._options.gl.deleteBuffer(this._indexBuffer);
            this._indexBuffer = null;
        }

        this._attributesConfigured = false;
        this._submissions.length = 0;
        this._submissionRendererIds.length = 0;
        this._batchCache.clear();
        this._missStreak.clear();
        this._cachedBufferOwner = null;
        this._replayWarnings.length = 0;
        this._resetClipRect();
        this._resetMaskState();
    }

    private _canReplayCache(
        entry: SceneSpriteBatchCacheEntry,
        params: SceneSpriteBatchRuntimeRenderParams,
        passId: string,
        cameraKey: string,
        budgetTotal: number,
        budgetRemaining: number
    ): boolean {
        return (
            entry.safe &&
            entry.entities === params.entities &&
            entry.cameraKey === cameraKey &&
            entry.viewportWidth === params.viewportWidth &&
            entry.viewportHeight === params.viewportHeight &&
            entry.budgetTotal === budgetTotal &&
            entry.budgetRemaining === budgetRemaining &&
            // Another pass uploaded into the shared buffers since this entry
            // was stored, so the cached batch ranges no longer match the GPU data.
            this._cachedBufferOwner === entry &&
            this._matchesEntitySignatures(entry, params.entities, passId) &&
            this._matchesMaskSignatures(entry)
        );
    }

    private _matchesMaskSignatures(entry: SceneSpriteBatchCacheEntry): boolean {
        for (let index = 0; index < entry.maskSignatures.length; index += 1) {
            const signature = entry.maskSignatures[index]!;
            if (
                !signature.entity.active ||
                signature.entity.revision !== signature.entityRevision ||
                signature.transform.revision !== signature.transformRevision ||
                signature.mask.revision !== signature.maskRevision
            ) {
                return false;
            }
        }
        return true;
    }

    private _collectMaskSignatures(
        entities: readonly Entity[]
    ): SceneSpriteMaskCacheSignature[] | null {
        const signatures: SceneSpriteMaskCacheSignature[] = [];
        for (let index = 0; index < entities.length; index += 1) {
            const entity = entities[index]!;
            const mask = entity.getComponent(SpriteMask);
            if (!mask) {
                continue;
            }
            const transform = entity.getComponent(Transform);
            if (!transform) {
                return null;
            }
            signatures.push({
                entity,
                mask,
                transform,
                entityRevision: entity.revision,
                transformRevision: transform.revision,
                maskRevision: mask.revision,
            });
        }
        return signatures;
    }

    private _matchesEntitySignatures(
        entry: SceneSpriteBatchCacheEntry,
        entities: readonly Entity[],
        passId: string
    ): boolean {
        if (entry.registeredEntityCount !== entities.length) {
            return false;
        }

        let renderableEntityCount = 0;
        for (let index = 0; index < entities.length; index += 1) {
            const entity = entities[index]!;
            if (entity.revision !== entry.entityRevisions[index]) {
                return false;
            }

            const transform = entry.transformRefs[index];
            if ((transform?.revision ?? 0) !== entry.transformRevisions[index]) {
                return false;
            }

            const renderer = entry.rendererRefs[index];
            if ((renderer?.revision ?? 0) !== entry.rendererRevisions[index]) {
                return false;
            }

            if (
                entity.active &&
                transform &&
                renderer &&
                renderer.enabled &&
                renderer.visible &&
                renderer.hasRenderableSource &&
                renderer.passId === passId
            ) {
                renderableEntityCount += 1;
            }
        }

        // Guards against a renderable-set change that slipped past the
        // revision snapshot (e.g. a component swapped between frames).
        return renderableEntityCount === entry.renderableEntityCount;
    }

    private _replayCache(
        entry: SceneSpriteBatchCacheEntry,
        params: SceneSpriteBatchRuntimeRenderParams,
        passId: string
    ): SceneSpriteBatchRuntimeRenderStats {
        return this._guard.run(entry.stats, () => {
            this._ensureResources();

            for (let index = 0; index < entry.rendererIds.length; index += 1) {
                params.frameState.markActiveRenderer(entry.rendererIds[index]!);
            }

            this._replayWarnings.length = 0;
            this._options.gl.bindVertexArray(this._vertexArray);
            let drawnBatchCount = 0;
            let failedSpriteCount = 0;
            for (const batch of entry.batches) {
                this._applyClipRect(
                    batch.key.clipRect,
                    params.viewportWidth,
                    params.viewportHeight
                );
                if (this._drawBatch(batch, entry.indexType, params, this._replayWarnings)) {
                    drawnBatchCount += 1;
                } else {
                    failedSpriteCount += batch.spriteCount;
                }
            }
            this._options.gl.bindVertexArray(null);
            this._resetClipRect();
            this._resetMaskState();

            if (
                failedSpriteCount === 0 &&
                drawnBatchCount === entry.stats.spriteBatchCount &&
                this._replayWarnings.length === 0
            ) {
                return entry.hitStats;
            }

            // A material or texture disappeared since the entry was built.
            // Drop it so the next frame rebuilds, and report the degraded draw.
            this._dropCacheEntry(passId);
            return Object.freeze({
                drawnSpriteCount: Math.max(0, entry.stats.drawnSpriteCount - failedSpriteCount),
                spriteBatchCount: drawnBatchCount,
                skippedSpriteCount: entry.stats.skippedSpriteCount + failedSpriteCount,
                warnings:
                    this._replayWarnings.length > 0
                        ? Object.freeze([...entry.stats.warnings, ...this._replayWarnings])
                        : entry.stats.warnings,
                cacheHit: true,
            });
        });
    }

    private _dropCacheEntry(passId: string): void {
        const entry = this._batchCache.get(passId);
        if (!entry) {
            return;
        }

        this._batchCache.delete(passId);
        this._missStreak.delete(passId);
        if (this._cachedBufferOwner === entry) {
            this._cachedBufferOwner = null;
        }
    }

    private _storeCacheEntry(
        passId: string,
        params: SceneSpriteBatchRuntimeRenderParams,
        cameraKey: string,
        budgetTotal: number,
        budgetRemaining: number,
        buildResult: Render2DSpriteBatchBuildResult,
        indexType: number,
        stats: SceneSpriteBatchRuntimeRenderStats
    ): void {
        const previous = this._batchCache.get(passId);
        const entities = params.entities;
        const registeredEntityCount = entities.length;
        const structureChanged =
            !previous || previous.entities !== entities || previous.registeredEntityCount !== registeredEntityCount;

        let entityRevisions: Uint32Array;
        let transformRevisions: Uint32Array;
        let rendererRevisions: Uint32Array;
        if (
            previous &&
            previous.entityRevisions.length === registeredEntityCount &&
            previous.transformRevisions.length === registeredEntityCount &&
            previous.rendererRevisions.length === registeredEntityCount
        ) {
            entityRevisions = previous.entityRevisions;
            transformRevisions = previous.transformRevisions;
            rendererRevisions = previous.rendererRevisions;
        } else {
            entityRevisions = new Uint32Array(registeredEntityCount);
            transformRevisions = new Uint32Array(registeredEntityCount);
            rendererRevisions = new Uint32Array(registeredEntityCount);
        }

        let renderableEntityCount = 0;
        let valuesChanged = false;
        let entityRevisionChanged = false;
        const transformRefs = previous ? previous.transformRefs : [];
        const rendererRefs = previous ? previous.rendererRefs : [];
        transformRefs.length = registeredEntityCount;
        rendererRefs.length = registeredEntityCount;

        for (let index = 0; index < registeredEntityCount; index += 1) {
            const entity = entities[index]!;
            const entityRevision = entity.revision;
            const previousEntityRevision = previous?.entityRevisions[index];
            const previousTransformRevision = previous?.transformRevisions[index];
            const previousRendererRevision = previous?.rendererRevisions[index];

            // Only re-query components when the entity changed structurally.
            // Dynamic sprite scenes keep the same entity/component graph and
            // therefore avoid two component lookups per entity every frame.
            let transform = structureChanged ? null : (transformRefs[index] ?? null);
            let renderer = structureChanged ? null : (rendererRefs[index] ?? null);
            if (structureChanged || (previous && entityRevision !== previousEntityRevision)) {
                transform = entity.getComponent(Transform) ?? null;
                renderer = entity.getComponent(SpriteRenderer) ?? null;
            }

            if (previous && !structureChanged && entityRevision !== previousEntityRevision) {
                entityRevisionChanged = true;
            }

            const transformRevision = transform?.revision ?? 0;
            const rendererRevision = renderer?.revision ?? 0;
            entityRevisions[index] = entityRevision;
            transformRefs[index] = transform;
            rendererRefs[index] = renderer;
            transformRevisions[index] = transformRevision;
            rendererRevisions[index] = rendererRevision;

            if (
                previous &&
                !structureChanged &&
                (entityRevision !== previousEntityRevision ||
                    transformRevision !== previousTransformRevision ||
                    rendererRevision !== previousRendererRevision)
            ) {
                valuesChanged = true;
            }

            if (
                entity.active &&
                transform &&
                renderer &&
                renderer.enabled &&
                renderer.visible &&
                renderer.hasRenderableSource &&
                renderer.passId === passId
            ) {
                renderableEntityCount += 1;
            }
        }

        // Mask components only need a full scene scan when the entity/component
        // graph changed. Transform-only dynamic frames just refresh the cached
        // mask revisions, avoiding 50k SpriteMask lookups every frame.
        let maskSignatures: readonly SceneSpriteMaskCacheSignature[];
        if (previous && !structureChanged && !entityRevisionChanged) {
            maskSignatures = previous.maskSignatures.map((signature) => ({
                ...signature,
                entityRevision: signature.entity.revision,
                transformRevision: signature.transform.revision,
                maskRevision: signature.mask.revision,
            }));
        } else {
            const collected = this._collectMaskSignatures(entities);
            if (!collected) {
                this._dropCacheEntry(passId);
                return;
            }
            maskSignatures = collected;
        }

        // A dynamic scene changes every frame. Updating only the cheap
        // signature snapshot avoids copying 50k renderer IDs and batch ranges
        // on every miss; the payload is stored once the scene settles.
        if (valuesChanged && !structureChanged) {
            const entry: SceneSpriteBatchCacheEntry = {
                entities,
                entityRevisions,
                transformRevisions,
                rendererRevisions,
                transformRefs,
                rendererRefs,
                registeredEntityCount,
                cameraKey,
                viewportWidth: params.viewportWidth,
                viewportHeight: params.viewportHeight,
                budgetTotal,
                budgetRemaining,
                renderableEntityCount,
                maskSignatures,
                batches: previous?.batches ?? [],
                indexType,
                rendererIds: previous?.rendererIds ?? [],
                stats,
                hitStats: Object.freeze({ ...stats, cacheHit: true }),
                safe: false,
            };
            this._batchCache.set(passId, entry);
            this._cachedBufferOwner = null;
            return;
        }

        // The builder reuses its result and scratch buffers, so copy the
        // batch ranges (keys are freshly cloned per build) into our own array.
        const batches = previous ? previous.batches : [];
        batches.length = buildResult.batches.length;
        for (let index = 0; index < buildResult.batches.length; index += 1) {
            const batch = buildResult.batches[index]!;
            batches[index] = {
                key: batch.key,
                spriteOffset: batch.spriteOffset,
                spriteCount: batch.spriteCount,
                quadCount: batch.quadCount,
                indexOffset: batch.indexOffset,
                indexCount: batch.indexCount,
            };
        }

        const rendererIds = previous ? previous.rendererIds : [];
        rendererIds.length = this._submissionRendererIds.length;
        for (let index = 0; index < this._submissionRendererIds.length; index += 1) {
            rendererIds[index] = this._submissionRendererIds[index]!;
        }

        const entry: SceneSpriteBatchCacheEntry = {
            entities,
            entityRevisions,
            transformRevisions,
            rendererRevisions,
            transformRefs,
            rendererRefs,
            registeredEntityCount,
            cameraKey,
            viewportWidth: params.viewportWidth,
            viewportHeight: params.viewportHeight,
            budgetTotal,
            budgetRemaining,
            renderableEntityCount,
            maskSignatures,
            batches,
            indexType,
            rendererIds,
            stats,
            hitStats: Object.freeze({ ...stats, cacheHit: true }),
            safe: true,
        };

        this._batchCache.set(passId, entry);
        this._cachedBufferOwner = entry;
        this._missStreak.delete(passId);
    }

    private _resolveSource(renderer: SpriteRenderer): Render2DSpriteSource | null {
        const materialId = renderer.materialId;
        if (materialId) {
            let cached = this._materialSourceCache.get(materialId);
            if (!cached) {
                cached = { kind: 'material', materialId };
                this._materialSourceCache.set(materialId, cached);
            }
            return cached;
        }

        const textureId = renderer.textureId;
        if (textureId) {
            let cached = this._textureSourceCache.get(textureId);
            if (!cached) {
                cached = { kind: 'texture', textureId };
                this._textureSourceCache.set(textureId, cached);
            }
            return cached;
        }

        return null;
    }

    /**
     * Direct homogeneous instance path. Returns `null` when the pass is not
     * eligible so the caller can fall back to the general collect/build path.
     */
    private _tryRenderMaskedDirect(
        params: SceneSpriteBatchRuntimeRenderParams,
        passId: string
    ): SceneSpriteBatchRuntimeRenderStats | null {
        if (this._instancedUnavailable) {
            return null;
        }

        const entities = params.entities;
        const entityCount = entities.length;
        if (entityCount < DIRECT_INSTANCE_MIN_ACTORS || params.renderPass.depthTest === false) {
            return null;
        }

        const needsBuild =
            this._maskedFastPassId !== passId ||
            this._maskedFastEntitiesRef !== entities ||
            this._maskedFastEntityCount !== entityCount;

        if (needsBuild) {
            this._maskedFastPassId = passId;
            this._maskedFastEntitiesRef = entities;
            this._maskedFastEntityCount = entityCount;
            this._maskedFastEligible = false;
            this._maskedFastCount = 0;
            this._maskedFastBatches.length = 0;

            // Collect eligible opaque, texture-sourced, non-sliced sprites
            // grouped by (immediate mask ancestor, textureId).
            const groupMap = new Map<
                Entity,
                Map<
                    string,
                    {
                        maskEntity: Entity;
                        maskTransform: Transform;
                        maskComponent: SpriteMask;
                        textureId: string;
                        transforms: Transform[];
                        renderers: SpriteRenderer[];
                    }
                >
            >();

            let total = 0;
            let hasAnyMask = false;

            for (let i = 0; i < entityCount; i += 1) {
                const entity = entities[i]!;
                if (!entity.active) {
                    continue;
                }
                const renderer = entity.getComponent(SpriteRenderer);
                if (
                    !renderer ||
                    !renderer.enabled ||
                    !renderer.visible ||
                    !renderer.hasRenderableSource ||
                    renderer.passId !== passId
                ) {
                    continue;
                }
                if (
                    renderer.materialId !== null ||
                    renderer.textureId === null ||
                    renderer.isNineSlice ||
                    renderer.getRenderSliceBorder() !== null ||
                    renderer.getRenderImageType() !== 'simple' ||
                    (renderer.getRenderColor().a ?? 1) < 1
                ) {
                    return null;
                }
                const transform = entity.getComponent(Transform);
                if (!transform) {
                    return null;
                }

                // Walk upward to find the immediate SpriteMask ancestor; bail
                // if there are nested masks (handled by the general path).
                let maskEntity: Entity | null = null;
                let maskComponent: SpriteMask | null = null;
                let maskTransform: Transform | null = null;
                for (let cur: Entity | undefined = entity; cur; cur = cur.parent) {
                    const m = cur.getComponent(SpriteMask);
                    if (m?.enabled) {
                        if (maskEntity !== null) {
                            return null;
                        }
                        const mt = cur.getComponent(Transform);
                        if (!mt) {
                            return null;
                        }
                        maskEntity = cur;
                        maskComponent = m;
                        maskTransform = mt;
                    }
                }
                if (!maskEntity || !maskComponent || !maskTransform) {
                    return null;
                }
                hasAnyMask = true;

                let byTex = groupMap.get(maskEntity);
                if (!byTex) {
                    byTex = new Map();
                    groupMap.set(maskEntity, byTex);
                }
                const texId = renderer.textureId;
                let bucket = byTex.get(texId);
                if (!bucket) {
                    bucket = {
                        maskEntity,
                        maskTransform,
                        maskComponent,
                        textureId: texId,
                        transforms: [],
                        renderers: [],
                    };
                    byTex.set(texId, bucket);
                }
                bucket.transforms.push(transform);
                bucket.renderers.push(renderer);
                total += 1;
            }

            if (!hasAnyMask || total === 0) {
                return null;
            }

            const floatsNeeded = total * 18;
            if (this._maskedFastInstanceData.length < floatsNeeded) {
                this._maskedFastInstanceData = new Float32Array(floatsNeeded);
            }
            const transforms = new Array<Transform>(total);
            const renderers = new Array<SpriteRenderer>(total);
            const slots = new Int32Array(total);
            const rendererRevs = new Uint32Array(total);
            const batches: typeof this._maskedFastBatches = [];
            const data = this._maskedFastInstanceData;

            let cursor = 0;
            for (const byTex of groupMap.values()) {
                for (const bucket of byTex.values()) {
                    const start = cursor;
                    const count = bucket.renderers.length;
                    for (let j = 0; j < count; j += 1) {
                        const r = bucket.renderers[j]!;
                        const t = bucket.transforms[j]!;
                        transforms[cursor] = t;
                        renderers[cursor] = r;
                        slots[cursor] = cursor;
                        rendererRevs[cursor] = r.revision;
                        this._writeMaskedFastStatic(data, cursor * 18, r);
                        cursor += 1;
                    }
                    batches.push({
                        textureId: bucket.textureId,
                        clipRect: null,
                        mask: null,
                        start,
                        count,
                        maskEntity: bucket.maskEntity,
                        maskTransform: bucket.maskTransform,
                        maskComponent: bucket.maskComponent,
                        maskEntityRev: -1,
                        maskTransformRev: -1,
                        maskComponentRev: -1,
                    });
                }
            }

            this._maskedFastTransforms = transforms;
            this._maskedFastRenderers = renderers;
            this._maskedFastSlots = slots;
            this._maskedFastRendererRevs = rendererRevs;
            this._maskedFastBatches = batches;
            this._maskedFastCount = total;
            this._maskedFastProjectionKey = '';
            this._maskedFastEligible = true;
        }

        if (!this._maskedFastEligible || this._maskedFastCount === 0) {
            return null;
        }

        const total = this._maskedFastCount;
        const renderer = this._ensureInstancedRenderer([]);
        if (!renderer) {
            return null;
        }

        // Update only the mask projections (typically 8 masks, not 5,000 sprites).
        const projectionKey = `${createRenderCacheCameraKey(params.cameraFrame, {
            width: params.viewportWidth,
            height: params.viewportHeight,
        })}|${params.viewportWidth}x${params.viewportHeight}`;
        const cameraChanged = this._maskedFastProjectionKey !== projectionKey;
        if (cameraChanged) {
            this._maskedFastProjectionKey = projectionKey;
        }

        const batches = this._maskedFastBatches;
        for (let b = 0, blen = batches.length; b < blen; b += 1) {
            const batch = batches[b]!;
            const mEntityRev = batch.maskEntity.revision;
            const mTransRev = batch.maskTransform.revision;
            const mCompRev = batch.maskComponent.revision;
            if (
                cameraChanged ||
                batch.maskEntityRev !== mEntityRev ||
                batch.maskTransformRev !== mTransRev ||
                batch.maskComponentRev !== mCompRev
            ) {
                const clipRect = this._projectMaskClipRect(
                    batch.maskTransform,
                    batch.maskComponent,
                    params.cameraFrame,
                    params.viewportWidth,
                    params.viewportHeight
                );
                if (!clipRect) {
                    return null;
                }
                const maskState =
                    batch.maskComponent.shape === 'rect'
                        ? null
                        : (this._createMaskState(batch.maskTransform, batch.maskComponent) ?? null);
                if (!maskState && batch.maskComponent.shape !== 'rect') {
                    return null;
                }
                batch.clipRect = clipRect;
                batch.mask = maskState;
                batch.maskEntityRev = mEntityRev;
                batch.maskTransformRev = mTransRev;
                batch.maskComponentRev = mCompRev;
            }
        }

        // Stream live transforms (and static attributes only if a renderer
        // revision bumped) straight into the persistent Float32Array.
        const data = this._maskedFastInstanceData;
        const transforms = this._maskedFastTransforms;
        const renderers = this._maskedFastRenderers;
        const revs = this._maskedFastRendererRevs;
        for (let i = 0; i < total; i += 1) {
            const m = transforms[i]!.worldMatrix.data;
            const offset = i * 18;
            data[offset] = m[0] ?? 0;
            data[offset + 1] = m[1] ?? 0;
            data[offset + 2] = m[4] ?? 0;
            data[offset + 3] = m[5] ?? 0;
            data[offset + 4] = m[3] ?? 0;
            data[offset + 5] = m[7] ?? 0;

            const r = renderers[i]!;
            const rev = r.revision;
            if (rev !== revs[i]) {
                revs[i] = rev;
                this._writeMaskedFastStatic(data, offset, r);
            }
        }

        const drawn = renderer.drawRawBatches(data, total, batches, params);
        if (drawn <= 0) {
            return null;
        }
        return Object.freeze({
            drawnSpriteCount: drawn,
            spriteBatchCount: batches.length,
            skippedSpriteCount: 0,
            warnings: EMPTY_WARNINGS,
            cacheHit: false,
        });
    }

    private _writeMaskedFastStatic(
        data: Float32Array,
        offset: number,
        renderer: SpriteRenderer
    ): void {
        const size = renderer.getRenderSize();
        const anchor = renderer.getRenderAnchor();
        const uv = renderer.getRenderUvRect();
        const color = renderer.getRenderColor();
        data[offset + 6] = size.x;
        data[offset + 7] = size.y;
        data[offset + 8] = anchor.x;
        data[offset + 9] = anchor.y;
        let u0 = uv.x;
        let v0 = uv.y;
        let u1 = uv.x + uv.width;
        let v1 = uv.y + uv.height;
        if (renderer.flipX) {
            const s = u0;
            u0 = u1;
            u1 = s;
        }
        if (renderer.flipY) {
            const s = v0;
            v0 = v1;
            v1 = s;
        }
        data[offset + 10] = u0;
        data[offset + 11] = v0;
        data[offset + 12] = u1 - u0;
        data[offset + 13] = v1 - v0;
        data[offset + 14] = color.r;
        data[offset + 15] = color.g;
        data[offset + 16] = color.b;
        data[offset + 17] = color.a ?? 1;
    }

    private _tryRenderDirectInstances(
        params: SceneSpriteBatchRuntimeRenderParams,
        passId: string
    ): SceneSpriteBatchRuntimeRenderStats | null {
        if (this._directInstanceUnavailable) {
            return null;
        }

        const entities = params.entities;
        if (entities.length < DIRECT_INSTANCE_MIN_ACTORS) {
            return null;
        }

        const slotBudget = this._resolveTextureSlotBudget();

        let renderer = this._instanceBufferRenderer;
        if (!renderer) {
            try {
                renderer = new SpriteInstanceBufferRenderer({
                    gl: this._options.gl,
                    resources: this._options.resources,
                    renderStateApplier: this._options.renderStateApplier,
                    stateCache: this._options.stateCache,
                    textureSlotBudget: slotBudget,
                });
                this._instanceBufferRenderer = renderer;
            } catch {
                this._directInstanceUnavailable = true;
                return null;
            }
        }

        let registry = this._instanceRegistries.get(passId);
        if (!registry) {
            registry = new SceneSpriteInstanceRegistry(slotBudget);
            this._instanceRegistries.set(passId, registry);
        }

        let status = registry.sync(entities, passId);
        if (status === 'ineligible') {
            return null;
        }
        if (status === 'empty') {
            registry.commit();
            return this._createEmptyDirectStats();
        }

        if (!registry.refresh(params.cameraFrame)) {
            // A component set changed between the structural snapshot and this
            // frame; rebuild once and retry. If it still cannot settle, fall
            // back to the general path for this frame.
            status = registry.sync(entities, passId);
            if (status === 'ineligible') {
                return null;
            }
            if (status === 'empty') {
                registry.commit();
                return this._createEmptyDirectStats();
            }
            if (!registry.refresh(params.cameraFrame)) {
                return null;
            }
        }

        if (registry.rebuiltThisFrame) {
            this._dropCacheEntry(passId);
        }

        const streamCount = registry.drawCount;
        if (streamCount <= 0 || registry.groupCount <= 0) {
            registry.commit();
            return this._createEmptyDirectStats();
        }

        let drawCount = streamCount;
        if (
            params.transparentBudget &&
            drawCount > params.transparentBudget.remaining
        ) {
            drawCount = Math.max(0, Math.floor(params.transparentBudget.remaining));
        }
        if (drawCount <= 0) {
            registry.commit();
            return this._createEmptyDirectStats();
        }

        if (!registry.cacheHit) {
            // Upload the whole draw-ordered stream so a later frame with a
            // larger transparent budget can draw the tail without re-uploading.
            renderer.upload(
                registry.transformData,
                registry.staticData,
                registry.drawCount,
                registry.staticsDirty
            );
        }
        const cacheHit = registry.cacheHit;
        registry.commit();

        if (params.frameState.tracksActiveRenderers) {
            registry.markActive(params.frameState);
        }

        const drawn = renderer.draw(registry, drawCount, params);
        if (drawn <= 0) {
            return null;
        }

        const spriteBatchCount =
            drawCount === streamCount
                ? registry.groupCount
                : this._countDrawnGroups(registry, drawCount);

        return Object.freeze({
            drawnSpriteCount: drawn,
            spriteBatchCount,
            skippedSpriteCount: 0,
            warnings: EMPTY_WARNINGS,
            cacheHit,
        });
    }

    /** Number of texture groups the first `limit` ordered instances fall in. */
    private _countDrawnGroups(
        registry: SceneSpriteInstanceRegistry,
        limit: number
    ): number {
        const ranges = registry.groupRanges;
        let groups = 0;
        for (let group = 0; group < registry.groupCount; group += 1) {
            if (ranges[group * 2]! >= limit) {
                break;
            }
            groups += 1;
        }
        return groups;
    }

    /**
     * Fragment sampler units available for multi-texture sprite batches.
     * Clamped to [1, 32]; a context that cannot answer `getParameter` keeps
     * the degenerate one-texture-per-group budget (previous behaviour).
     */
    private _resolveTextureSlotBudget(): number {
        if (this._textureSlotBudget >= 0) {
            return this._textureSlotBudget;
        }
        let budget = 1;
        try {
            const units = this._options.gl.getParameter(this._options.gl.MAX_TEXTURE_IMAGE_UNITS);
            if (typeof units === 'number' && Number.isFinite(units)) {
                budget = Math.max(1, Math.min(32, Math.floor(units)));
            }
        } catch {
            budget = 1;
        }
        this._textureSlotBudget = budget;
        return budget;
    }

    private _createEmptyDirectStats(): SceneSpriteBatchRuntimeRenderStats {
        return Object.freeze({
            drawnSpriteCount: 0,
            spriteBatchCount: 0,
            skippedSpriteCount: 0,
            warnings: EMPTY_WARNINGS,
            cacheHit: true,
        });
    }

    private _tryDrawInstanced(
        submissions: readonly Render2DSpriteSubmission[],
        count: number,
        params: SceneSpriteBatchRuntimeRenderParams,
        warnings: string[]
    ): { readonly drawnSpriteCount: number; readonly spriteBatchCount: number } | null {
        if (this._instancedUnavailable || count <= 0) {
            return null;
        }

        let singleTextureId: string | null = null;
        let uniformTexture = true;
        let hasMaskOrClip = false;

        for (let index = 0; index < count; index += 1) {
            const submission = submissions[index]!;
            if (
                submission.source.kind !== 'texture' ||
                submission.slice !== undefined ||
                submission.tile !== undefined ||
                submission.fill !== undefined
            ) {
                return null;
            }
            if (submission.mask !== undefined || submission.clipRect !== undefined) {
                hasMaskOrClip = true;
            }
            if (singleTextureId === null) {
                singleTextureId = submission.source.textureId;
            } else if (singleTextureId !== submission.source.textureId) {
                uniformTexture = false;
            }
        }

        if (singleTextureId === null) {
            return null;
        }

        if (!hasMaskOrClip && uniformTexture) {
            if (!this._options.resources.textures.get(singleTextureId)) {
                return null;
            }
            const renderer = this._ensureInstancedRenderer(warnings);
            if (!renderer) {
                return null;
            }
            const drawn = renderer.draw(submissions, count, params, singleTextureId);
            return drawn > 0 ? { drawnSpriteCount: drawn, spriteBatchCount: 1 } : null;
        }

        // Group contiguous runs sharing (textureId, clipRect, mask) so masked
        // passes draw via GPU instancing instead of CPU vertex transformation.
        const batches = this._instancedBatches;
        batches.length = 0;
        let runStart = 0;
        let runTextureId = (submissions[0]!.source as { kind: 'texture'; textureId: string }).textureId;
        let runClipRect = submissions[0]!.clipRect ?? null;
        let runMask = submissions[0]!.mask ?? null;

        for (let index = 1; index < count; index += 1) {
            const submission = submissions[index]!;
            const textureId = (submission.source as { kind: 'texture'; textureId: string }).textureId;
            const clipRect = submission.clipRect ?? null;
            const mask = submission.mask ?? null;
            if (textureId !== runTextureId || clipRect !== runClipRect || mask !== runMask) {
                batches.push({
                    textureId: runTextureId,
                    clipRect: runClipRect,
                    mask: runMask,
                    start: runStart,
                    count: index - runStart,
                });
                runStart = index;
                runTextureId = textureId;
                runClipRect = clipRect;
                runMask = mask;
            }
        }
        batches.push({
            textureId: runTextureId,
            clipRect: runClipRect,
            mask: runMask,
            start: runStart,
            count: count - runStart,
        });

        // Fall back if too fragmented (e.g., per-sprite unique state with tiny batches).
        if (batches.length > count * 0.5 && count < 64) {
            return null;
        }

        const renderer = this._ensureInstancedRenderer(warnings);
        if (!renderer) {
            return null;
        }
        const drawn = renderer.drawBatches(submissions, count, batches, params);
        return drawn > 0 ? { drawnSpriteCount: drawn, spriteBatchCount: batches.length } : null;
    }

    private _ensureInstancedRenderer(warnings: string[]): SpriteInstancedRenderer | null {
        let renderer = this._instancedRenderer;
        if (!renderer) {
            try {
                renderer = new SpriteInstancedRenderer({
                    gl: this._options.gl,
                    resources: this._options.resources,
                    renderStateApplier: this._options.renderStateApplier,
                    stateCache: this._options.stateCache,
                });
                this._instancedRenderer = renderer;
            } catch (error) {
                this._instancedUnavailable = true;
                warnings.push(
                    `sprite instanced path unavailable: ${
                        error instanceof Error ? error.message : String(error)
                    }`
                );
                return null;
            }
        }
        return renderer;
    }

    private _ensureResources(): void {
        if (!this._defaultShader) {
            this._defaultShader = this._shaderFactory.create(
                createSprite2DShaderDefinition('__scene/runtime-sprite-2d')
            );
        }

        if (!this._vertexArray) {
            this._vertexArray = this._options.gl.createVertexArray();
            if (!this._vertexArray) {
                throw new SceneMeshError('Failed to create 2D sprite vertex array');
            }
        }

        if (!this._vertexBuffer) {
            this._vertexBuffer = this._options.gl.createBuffer();
            if (!this._vertexBuffer) {
                throw new SceneMeshError('Failed to create 2D sprite vertex buffer');
            }
        }

        if (!this._indexBuffer) {
            this._indexBuffer = this._options.gl.createBuffer();
            if (!this._indexBuffer) {
                throw new SceneMeshError('Failed to create 2D sprite index buffer');
            }
        }

        if (this._attributesConfigured) {
            return;
        }

        this._options.gl.bindVertexArray(this._vertexArray);
        this._options.gl.bindBuffer(this._options.gl.ARRAY_BUFFER, this._vertexBuffer);
        this._options.gl.bindBuffer(this._options.gl.ELEMENT_ARRAY_BUFFER, this._indexBuffer);
        this._options.gl.enableVertexAttribArray(0);
        this._options.gl.vertexAttribPointer(
            0,
            3,
            this._options.gl.FLOAT,
            false,
            RENDER_2D_SPRITE_VERTEX_STRIDE,
            0
        );
        this._options.gl.enableVertexAttribArray(2);
        this._options.gl.vertexAttribPointer(
            2,
            2,
            this._options.gl.FLOAT,
            false,
            RENDER_2D_SPRITE_VERTEX_STRIDE,
            12
        );
        this._options.gl.enableVertexAttribArray(3);
        this._options.gl.vertexAttribPointer(
            3,
            4,
            this._options.gl.UNSIGNED_BYTE,
            true,
            RENDER_2D_SPRITE_VERTEX_STRIDE,
            20
        );
        this._options.gl.bindVertexArray(null);
        this._attributesConfigured = true;
    }

    private _upload(buildResult: Render2DSpriteBatchBuildResult): void {
        this._options.gl.bindVertexArray(this._vertexArray);
        this._options.gl.bindBuffer(this._options.gl.ARRAY_BUFFER, this._vertexBuffer);

        const vertexByteLength = buildResult.vertexByteLength;
        if (this._vertexBufferSize === vertexByteLength) {
            this._options.gl.bufferSubData(
                this._options.gl.ARRAY_BUFFER,
                0,
                buildResult.vertexData
            );
        } else {
            this._options.gl.bufferData(
                this._options.gl.ARRAY_BUFFER,
                buildResult.vertexData,
                this._options.gl.DYNAMIC_DRAW
            );
            this._vertexBufferSize = vertexByteLength;
        }

        this._options.gl.bindBuffer(this._options.gl.ELEMENT_ARRAY_BUFFER, this._indexBuffer);

        const indexByteLength = buildResult.indexData.byteLength;
        if (this._indexBufferSize === indexByteLength) {
            this._options.gl.bufferSubData(
                this._options.gl.ELEMENT_ARRAY_BUFFER,
                0,
                buildResult.indexData
            );
        } else {
            this._options.gl.bufferData(
                this._options.gl.ELEMENT_ARRAY_BUFFER,
                buildResult.indexData,
                this._options.gl.DYNAMIC_DRAW
            );
            this._indexBufferSize = indexByteLength;
        }
    }

    private _drawBatch(
        batch: Render2DSpriteBatchRange,
        indexType: number,
        params: SceneSpriteBatchRuntimeRenderParams,
        warnings: string[]
    ): boolean {
        if (batch.key.source.kind === 'material') {
            return this._drawMaterialBatch(batch, indexType, params, warnings);
        }

        return this._drawTextureBatch(batch, indexType, params, warnings);
    }

    private _drawMaterialBatch(
        batch: Render2DSpriteBatchRange,
        indexType: number,
        params: SceneSpriteBatchRuntimeRenderParams,
        warnings: string[]
    ): boolean {
        if (batch.key.source.kind !== 'material') {
            return false;
        }

        const materialId = batch.key.source.materialId;
        const material = this._options.resources.materials.get(materialId);
        if (!material) {
            warnings.push(`sprite batch skipped: missing material '${materialId}'`);
            return false;
        }

        const materialPass = resolveSceneMaterialPass(material, params.renderPass.materialPassId);
        if (params.renderPass.materialPassId !== null && !materialPass) {
            warnings.push(
                `sprite batch skipped: missing pass '${params.renderPass.materialPassId}' for material '${materialId}'`
            );
            return false;
        }

        const shader = this._options.resources.shaders.get(material.shaderId);
        if (!shader) {
            warnings.push(
                `sprite batch skipped: missing shader '${material.shaderId}' for material '${materialId}'`
            );
            return false;
        }
        if (!this._isSpriteShader(shader)) {
            warnings.push(
                `sprite batch skipped: shader '${material.shaderId}' missing required sprite uniforms for material '${materialId}'`
            );
            return false;
        }

        let spriteTextureId: string;
        try {
            spriteTextureId = resolveSceneSpriteMaterialBinding(material).textureId;
        } catch {
            warnings.push(
                `sprite batch skipped: material '${materialId}' missing required texture binding 'u_MainTex'`
            );
            return false;
        }
        if (!this._options.resources.textures.get(spriteTextureId)) {
            warnings.push(
                `sprite batch skipped: missing texture '${spriteTextureId}' for material '${materialId}'`
            );
            return false;
        }

        this._options.renderStateApplier.apply(shader, params.renderPass, materialPass);
        this._options.gl.useProgram(shader.program);
        this._options.uniformWriter.write(
            shader,
            'u_ViewProjection',
            params.cameraFrame.viewProjectionMatrix
        );
        this._applyMaskUniforms(shader, batch.key.mask);
        this._options.materialTextureBinder.bind(
            shader,
            material,
            this._options.resources,
            this._options.textureUniformSetter
        );

        for (const [name, value] of material.uniforms) {
            this._options.uniformWriter.write(shader, name, value);
        }

        this._options.gl.drawElements(
            this._options.renderStateApplier.resolvePrimitiveMode(
                this._options.gl.TRIANGLES,
                materialPass
            ),
            batch.indexCount,
            indexType,
            batch.indexOffset * this._resolveIndexByteSize(indexType)
        );
        params.frameState.recordDraw({
            topology: materialPass?.primitive
                ? this._options.renderStateApplier.resolvePrimitiveTopology(materialPass.primitive)
                : 'triangles',
            indexCount: batch.indexCount,
            vertexCount: 0,
        });
        this._options.materialTextureBinder.unbind();
        return true;
    }

    private _drawTextureBatch(
        batch: Render2DSpriteBatchRange,
        indexType: number,
        params: SceneSpriteBatchRuntimeRenderParams,
        warnings: string[]
    ): boolean {
        if (batch.key.source.kind !== 'texture') {
            return false;
        }

        const textureId = batch.key.source.textureId;
        const texture = this._options.resources.textures.get(textureId);
        const shader = this._defaultShader;
        if (!texture) {
            warnings.push(`sprite batch skipped: missing texture '${textureId}'`);
            return false;
        }
        if (!shader) {
            warnings.push(
                `sprite batch skipped: missing default sprite shader for texture '${textureId}'`
            );
            return false;
        }

        this._options.renderStateApplier.apply(shader, params.renderPass, null);
        this._options.gl.useProgram(shader.program);
        this._options.uniformWriter.write(
            shader,
            'u_ViewProjection',
            params.cameraFrame.viewProjectionMatrix
        );
        this._applyMaskUniforms(shader, batch.key.mask);
        texture.texture.bind(0);
        this._options.resources.resolveSampler(texture.samplerId).bind(0);
        this._options.uniformWriter.write(shader, 'u_MainTex', 0);
        this._options.gl.drawElements(
            this._options.gl.TRIANGLES,
            batch.indexCount,
            indexType,
            batch.indexOffset * this._resolveIndexByteSize(indexType)
        );
        params.frameState.recordDraw({
            topology: 'triangles',
            indexCount: batch.indexCount,
            vertexCount: 0,
        });
        this._options.gl.bindSampler(0, null);
        this._options.gl.activeTexture(this._options.gl.TEXTURE0);
        this._options.gl.bindTexture(this._options.gl.TEXTURE_2D, null);
        return true;
    }

    private _prepareMaskProjectionCache(
        cameraFrame: SceneCameraFrameState,
        viewportWidth: number,
        viewportHeight: number
    ): void {
        const projectionKey = `${createRenderCacheCameraKey(cameraFrame, {
            width: viewportWidth,
            height: viewportHeight,
        })}|${viewportWidth}x${viewportHeight}`;
        if (this._maskProjectionKey !== projectionKey) {
            this._maskProjectionKey = projectionKey;
            this._maskProjectionCache.clear();
        }
        this._maskFrameId = (this._maskFrameId + 1) >>> 0;
    }

    private _resolveMaskState(
        entity: Entity,
        cameraFrame: SceneCameraFrameState,
        viewportWidth: number,
        viewportHeight: number
    ): SceneResolvedSpriteMaskState | null {
        const frameId = this._maskFrameId;
        const entityRevision = entity.revision;
        let cached = this._frameEntityMaskCache.get(entity);
        if (cached && cached.frameId === frameId && cached.entityRevision === entityRevision) {
            return cached.state;
        }

        let selfMask: SpriteMask | null;
        let parent: Entity | undefined;
        if (cached && cached.entityRevision === entityRevision) {
            selfMask = cached.selfMask;
            parent = cached.parent;
        } else {
            selfMask = entity.getComponent(SpriteMask) ?? null;
            parent = entity.parent;
        }

        if (!selfMask?.enabled) {
            const state = !parent
                ? this._emptyMaskState
                : this._resolveMaskState(parent, cameraFrame, viewportWidth, viewportHeight);
            if (cached) {
                cached.frameId = frameId;
                cached.entityRevision = entityRevision;
                cached.selfMask = selfMask;
                cached.parent = parent;
                cached.state = state;
            } else {
                this._frameEntityMaskCache.set(entity, {
                    frameId,
                    entityRevision,
                    selfMask,
                    parent,
                    state,
                });
            }
            return state;
        }

        let clipRect: Render2DRectLike | undefined;
        let shapeMask: Render2DSpriteMask | undefined;
        let current: Entity | undefined = entity;

        while (current) {
            const mask = current.getComponent(SpriteMask);
            if (mask?.enabled) {
                const transform = current.getComponent(Transform);
                if (!transform) {
                    return null;
                }

                let projected = this._maskProjectionCache.get(current);
                if (
                    !projected ||
                    projected.entityRevision !== current.revision ||
                    projected.transformRevision !== transform.revision ||
                    projected.maskRevision !== mask.revision
                ) {
                    const maskClipRect = this._projectMaskClipRect(
                        transform,
                        mask,
                        cameraFrame,
                        viewportWidth,
                        viewportHeight
                    );
                    if (!maskClipRect) {
                        return null;
                    }
                    const resolvedShapeMask =
                        mask.shape === 'rect'
                            ? undefined
                            : this._createMaskState(transform, mask);
                    if (!resolvedShapeMask && mask.shape !== 'rect') {
                        return null;
                    }
                    projected = {
                        entityRevision: current.revision,
                        transformRevision: transform.revision,
                        maskRevision: mask.revision,
                        clipRect: maskClipRect,
                        shapeMask: resolvedShapeMask,
                    };
                    this._maskProjectionCache.set(current, projected);
                }

                const maskClipRect = projected.clipRect;
                if (!maskClipRect) {
                    return null;
                }

                const nextClipRect = clipRect
                    ? Rect.intersect(clipRect, maskClipRect)
                    : maskClipRect;
                if (!nextClipRect) {
                    return null;
                }

                clipRect = nextClipRect;

                if (!shapeMask && projected.shapeMask) {
                    shapeMask = projected.shapeMask;
                }
            }

            current = current.parent;
        }

        if (cached) {
            cached.frameId = frameId;
            cached.entityRevision = entityRevision;
            cached.selfMask = selfMask;
            cached.parent = parent;
            cached.state = {
                clipRect: clipRect ?? null,
                mask: shapeMask ?? null,
            };
            return cached.state;
        }
        const result: SceneResolvedSpriteMaskState = {
            clipRect: clipRect ?? null,
            mask: shapeMask ?? null,
        };
        this._frameEntityMaskCache.set(entity, {
            frameId,
            entityRevision,
            selfMask,
            parent,
            state: result,
        });
        return result;
    }

    private _createMaskState(
        transform: Transform,
        mask: SpriteMask
    ): Render2DSpriteMask | undefined {
        if (mask.size.x <= 0 || mask.size.y <= 0) {
            return undefined;
        }

        const inverseWorldMatrix = transform.worldMatrix.clone().invert().data;

        return {
            shape: mask.shape === 'circle' ? 'circle' : 'rounded-rect',
            inverseWorldMatrix: Array.from(inverseWorldMatrix, (entry) => Number(entry ?? 0)),
            size: {
                width: mask.size.x,
                height: mask.size.y,
            },
            anchor: {
                x: mask.anchor.x,
                y: mask.anchor.y,
            },
            ...(mask.cornerRadius !== null && mask.cornerRadius !== undefined
                ? { cornerRadius: mask.cornerRadius }
                : {
                      cornerRadius:
                          mask.shape === 'rounded-rect'
                              ? Math.min(mask.size.x, mask.size.y) * 0.125
                              : undefined,
                  }),
        };
    }

    private _projectMaskClipRect(
        transform: Transform,
        mask: SpriteMask,
        cameraFrame: SceneCameraFrameState,
        viewportWidth: number,
        viewportHeight: number
    ): Render2DRectLike | null {
        if (mask.size.x <= 0 || mask.size.y <= 0) {
            return null;
        }

        const worldMatrix = transform.worldMatrix.data;
        const viewProjectionMatrix = cameraFrame.viewProjectionMatrix.data;
        const minX = -mask.anchor.x * mask.size.x;
        const minY = -mask.anchor.y * mask.size.y;
        const maxX = minX + mask.size.x;
        const maxY = minY + mask.size.y;

        let screenMinX = Number.POSITIVE_INFINITY;
        let screenMinY = Number.POSITIVE_INFINITY;
        let screenMaxX = Number.NEGATIVE_INFINITY;
        let screenMaxY = Number.NEGATIVE_INFINITY;

        const corners = [
            [minX, minY],
            [maxX, minY],
            [maxX, maxY],
            [minX, maxY],
        ] as const;

        for (let index = 0; index < corners.length; index += 1) {
            const corner = corners[index]!;
            const worldPoint = transformPoint2D(
                worldMatrix,
                corner[0],
                corner[1],
                this._worldPointScratch
            );
            const screenPoint = projectWorldPoint(
                viewProjectionMatrix,
                worldPoint[0]!,
                worldPoint[1]!,
                worldPoint[2]!,
                viewportWidth,
                viewportHeight,
                this._screenPointScratch
            );

            if (!Number.isFinite(screenPoint[0]) || !Number.isFinite(screenPoint[1])) {
                return null;
            }

            screenMinX = Math.min(screenMinX, screenPoint[0]!);
            screenMinY = Math.min(screenMinY, screenPoint[1]!);
            screenMaxX = Math.max(screenMaxX, screenPoint[0]!);
            screenMaxY = Math.max(screenMaxY, screenPoint[1]!);
        }

        const clipX = Math.max(0, Math.floor(screenMinX));
        const clipY = Math.max(0, Math.floor(screenMinY));
        const clipMaxX = Math.min(viewportWidth, Math.ceil(screenMaxX));
        const clipMaxY = Math.min(viewportHeight, Math.ceil(screenMaxY));
        const width = clipMaxX - clipX;
        const height = clipMaxY - clipY;

        if (width <= 0 || height <= 0) {
            return null;
        }

        return { x: clipX, y: clipY, width, height };
    }

    /**
     * Mask/clip state forces a batch split whenever two adjacent sprites are
     * masked by different groups. When every sprite is opaque and the pass uses
     * depth testing, draw order across mask groups cannot change the pixels, so
     * a stable grouping by (clipRect, mask) collapses thousands of one-sprite
     * batches into one per mask group while preserving order inside each group.
     * Blended or depth-less passes keep exact submission order.
     */
    private _groupOpaqueMaskedSubmissions(): void {
        const submissions = this._submissions;
        const rendererIds = this._submissionRendererIds;
        const count = submissions.length;
        if (count < 4) {
            return;
        }

        // Group by (clipRect, mask) object identity — _maskProjectionCache
        // shares the exact same clipRect/mask reference across all sprites
        // under a mask, avoiding 5,000× 16-float string concatenations per frame.
        const byClip = this._groupByClip;
        const pool = this._groupArrayPool;
        let poolCursor = 0;
        for (const byMask of byClip.values()) {
            for (const arr of byMask.values()) {
                arr.length = 0;
                pool[poolCursor++] = arr;
            }
            byMask.clear();
        }
        byClip.clear();
        let groupCount = 0;

        for (let index = 0; index < count; index += 1) {
            const submission = submissions[index]!;
            // Only texture-sourced opaque sprites: material blend state is not
            // observable at the submission layer.
            if (submission.source.kind !== 'texture' || (submission.color.a ?? 1) < 1) {
                return;
            }
            const clip = submission.clipRect ?? null;
            const mask = submission.mask ?? null;
            let byMask = byClip.get(clip);
            if (!byMask) {
                byMask = new Map();
                byClip.set(clip, byMask);
            }
            let indices = byMask.get(mask);
            if (!indices) {
                indices = poolCursor > 0 ? pool[--poolCursor]! : [];
                byMask.set(mask, indices);
                groupCount += 1;
            }
            indices.push(index);
        }

        if (groupCount <= 1) {
            return;
        }

        const orderedSubmissions = this._groupOrderedSubmissions;
        const orderedRendererIds = this._groupOrderedRendererIds;
        orderedSubmissions.length = count;
        orderedRendererIds.length = count;
        let cursor = 0;
        for (const byMask of byClip.values()) {
            for (const indices of byMask.values()) {
                for (let i = 0, len = indices.length; i < len; i += 1) {
                    const src = indices[i]!;
                    orderedSubmissions[cursor] = submissions[src]!;
                    orderedRendererIds[cursor] = rendererIds[src]!;
                    cursor += 1;
                }
            }
        }
        for (let index = 0; index < count; index += 1) {
            submissions[index] = orderedSubmissions[index]!;
            rendererIds[index] = orderedRendererIds[index]!;
        }
    }

    private _applyClipRect(
        clipRect: Render2DRectLike | null,
        viewportWidth: number,
        viewportHeight: number
    ): void {
        if (!clipRect) {
            if (this._scissorEnabled) {
                this._options.gl.disable?.(this._options.gl.SCISSOR_TEST);
                this._scissorEnabled = false;
                this._activeClipRect = null;
            }
            return;
        }

        if (!this._scissorEnabled) {
            this._options.gl.enable?.(this._options.gl.SCISSOR_TEST);
            this._scissorEnabled = true;
        }

        const clampedClipRect = {
            x: Math.max(0, Math.floor(clipRect.x)),
            y: Math.max(0, Math.floor(clipRect.y)),
            width: 0,
            height: 0,
        };
        const clipMaxX = Math.min(viewportWidth, Math.ceil(clipRect.x + clipRect.width));
        const clipMaxY = Math.min(viewportHeight, Math.ceil(clipRect.y + clipRect.height));
        clampedClipRect.width = Math.max(0, clipMaxX - clampedClipRect.x);
        clampedClipRect.height = Math.max(0, clipMaxY - clampedClipRect.y);

        if (clampedClipRect.width === 0 || clampedClipRect.height === 0) {
            if (this._scissorEnabled) {
                this._options.gl.disable?.(this._options.gl.SCISSOR_TEST);
                this._scissorEnabled = false;
            }
            this._activeClipRect = null;
            return;
        }

        if (this._activeClipRect && Rect.equals(this._activeClipRect, clampedClipRect)) {
            return;
        }

        this._options.gl.scissor?.(
            clampedClipRect.x,
            clampedClipRect.y,
            clampedClipRect.width,
            clampedClipRect.height
        );
        this._activeClipRect = clampedClipRect;
    }

    private _applyMaskUniforms(
        shader: SceneShaderResource,
        mask: Render2DSpriteMask | null | undefined
    ): void {
        if (!mask) {
            this._options.uniformWriter.write(shader, 'u_MaskShape', 0);
            this._activeMask = null;
            return;
        }

        this._options.uniformWriter.write(shader, 'u_MaskShape', mask.shape === 'circle' ? 1 : 2);
        this._options.uniformWriter.write(
            shader,
            'u_MaskWorldToLocal',
            Array.from(mask.inverseWorldMatrix, (entry) => Number(entry ?? 0))
        );
        this._options.uniformWriter.write(shader, 'u_MaskSize', [
            mask.size.width,
            mask.size.height,
        ]);
        this._options.uniformWriter.write(shader, 'u_MaskAnchor', [mask.anchor.x, mask.anchor.y]);
        this._options.uniformWriter.write(shader, 'u_MaskCornerRadius', mask.cornerRadius ?? 0);
        this._activeMask = mask;
    }

    private _resetClipRect(): void {
        if (this._scissorEnabled) {
            this._options.gl.disable?.(this._options.gl.SCISSOR_TEST);
            this._scissorEnabled = false;
        }

        this._activeClipRect = null;
    }

    private _resetMaskState(): void {
        this._activeMask = null;
    }

    private _isSpriteShader(shader: SceneShaderResource): boolean {
        return isRender2DSpriteUniformNames(shader.uniformNames);
    }

    private _resolveIndexByteSize(indexType: number): number {
        return indexType === this._options.gl.UNSIGNED_INT
            ? Uint32Array.BYTES_PER_ELEMENT
            : Uint16Array.BYTES_PER_ELEMENT;
    }
}
