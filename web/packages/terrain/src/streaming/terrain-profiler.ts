import { TerrainError, TerrainErrorCode } from '../errors';

/**
 * Zero-allocation ring-buffer CPU/GPU telemetry profiler for terrain authoring
 * and runtime streaming (`TerrainFrameProfiler`).
 *
 * Tracks per-frame timings (`lodEvalMs`, `meshUploadMs`, `foliageMs`, `sculptMs`,
 * `totalFrameMs`) and geometry/bandwidth counters (`visibleTiles`, `culledTiles`,
 * `drawnTriangles`, `fullTriangles`, `gpuUploadBytes`) across a fixed window
 * without allocating per frame.
 */
export interface TerrainFrameSample {
    /** CPU submission time for this frame (ms). */
    readonly totalFrameMs: number;
    /** Real wall-clock interval since previous rendered frame (ms, optional). */
    readonly frameIntervalMs?: number;
    /** Asynchronous GPU execution time from EXT_disjoint_timer_query_webgl2 (ms, null if unavailable). */
    readonly gpuFrameMs?: number | null;
    readonly lodEvalMs: number;
    readonly meshUploadMs: number;
    readonly foliageMs: number;
    readonly sculptMs: number;
    readonly visibleTiles: number;
    readonly culledTiles: number;
    readonly lod0Count: number;
    readonly lod1Count: number;
    readonly lod2Count: number;
    readonly drawnTriangles: number;
    readonly fullTriangles: number;
    readonly gpuUploadBytes: number;
}

export interface TerrainProfilerSummary {
    readonly sampleCount: number;
    readonly avgFrameMs: number;
    readonly p95FrameMs: number;
    readonly maxFrameMs: number;
    readonly avgFrameIntervalMs: number;
    readonly avgGpuFrameMs: number | null;
    readonly avgLodEvalMs: number;
    readonly avgMeshUploadMs: number;
    readonly avgSculptMs: number;
    readonly lastSculptMs: number;
    readonly estimatedFps: number;
    readonly lastVisibleTiles: number;
    readonly lastCulledTiles: number;
    readonly lastLod0Count: number;
    readonly lastLod1Count: number;
    readonly lastLod2Count: number;
    readonly lastDrawnTriangles: number;
    readonly lastFullTriangles: number;
    readonly triangleReductionPct: number;
    readonly lastGpuUploadBytes: number;
}

const DEFAULT_WINDOW_SIZE = 64;

export class TerrainFrameProfiler {
    private readonly _capacity: number;
    private readonly _totalMs: Float64Array;
    private readonly _intervalMs: Float64Array;
    private readonly _gpuMs: Float64Array;
    private readonly _lodMs: Float64Array;
    private readonly _uploadMs: Float64Array;
    private readonly _sculptMs: Float64Array;
    private readonly _scratchSort: Float64Array;
    private _cursor = 0;
    private _count = 0;

    private _lastSculptMs = 0;
    private _lastVisibleTiles = 0;
    private _lastCulledTiles = 0;
    private _lastLod0 = 0;
    private _lastLod1 = 0;
    private _lastLod2 = 0;
    private _lastDrawnTris = 0;
    private _lastFullTris = 0;
    private _lastUploadBytes = 0;

    constructor(windowSize = DEFAULT_WINDOW_SIZE) {
        if (!Number.isInteger(windowSize) || windowSize < 4 || windowSize > 1024) {
            throw new TerrainError(
                `Invalid profiler windowSize: ${windowSize}. Expected integer in [4, 1024].`,
                TerrainErrorCode.VALIDATION_FAILED,
                { windowSize }
            );
        }
        this._capacity = windowSize;
        this._totalMs = new Float64Array(windowSize);
        this._intervalMs = new Float64Array(windowSize);
        this._gpuMs = new Float64Array(windowSize).fill(-1);
        this._lodMs = new Float64Array(windowSize);
        this._uploadMs = new Float64Array(windowSize);
        this._sculptMs = new Float64Array(windowSize);
        this._scratchSort = new Float64Array(windowSize);
    }

    get capacity(): number {
        return this._capacity;
    }

    get sampleCount(): number {
        return this._count;
    }

    /** Records one terrain frame telemetry sample with zero heap allocation. */
    record(sample: TerrainFrameSample): void {
        const idx = this._cursor;
        this._totalMs[idx] = Math.max(0, sample.totalFrameMs);
        this._intervalMs[idx] =
            sample.frameIntervalMs !== undefined && Number.isFinite(sample.frameIntervalMs)
                ? Math.max(0, sample.frameIntervalMs)
                : 0;
        this._gpuMs[idx] =
            sample.gpuFrameMs !== undefined &&
            sample.gpuFrameMs !== null &&
            Number.isFinite(sample.gpuFrameMs)
                ? Math.max(0, sample.gpuFrameMs)
                : -1;
        this._lodMs[idx] = Math.max(0, sample.lodEvalMs);
        this._uploadMs[idx] = Math.max(0, sample.meshUploadMs);
        this._sculptMs[idx] = Math.max(0, sample.sculptMs);
        if (sample.sculptMs > 0) {
            this._lastSculptMs = sample.sculptMs;
        }

        this._cursor = (idx + 1) % this._capacity;
        if (this._count < this._capacity) {
            this._count += 1;
        }

        this._lastVisibleTiles = sample.visibleTiles;
        this._lastCulledTiles = sample.culledTiles;
        this._lastLod0 = sample.lod0Count;
        this._lastLod1 = sample.lod1Count;
        this._lastLod2 = sample.lod2Count;
        this._lastDrawnTris = sample.drawnTriangles;
        this._lastFullTris = sample.fullTriangles;
        this._lastUploadBytes = sample.gpuUploadBytes;
    }

    /** Clears all recorded samples. */
    reset(): void {
        this._cursor = 0;
        this._count = 0;
        this._totalMs.fill(0);
        this._intervalMs.fill(0);
        this._gpuMs.fill(-1);
        this._lodMs.fill(0);
        this._uploadMs.fill(0);
        this._sculptMs.fill(0);
        this._lastSculptMs = 0;
        this._lastVisibleTiles = 0;
        this._lastCulledTiles = 0;
        this._lastLod0 = 0;
        this._lastLod1 = 0;
        this._lastLod2 = 0;
        this._lastDrawnTris = 0;
        this._lastFullTris = 0;
        this._lastUploadBytes = 0;
    }

    /** Computes rolling avg, p95, max, estimated FPS, and triangle savings. */
    getSummary(): TerrainProfilerSummary {
        const n = this._count;
        if (n === 0) {
            return Object.freeze({
                sampleCount: 0,
                avgFrameMs: 0,
                p95FrameMs: 0,
                maxFrameMs: 0,
                avgFrameIntervalMs: 0,
                avgGpuFrameMs: null,
                avgLodEvalMs: 0,
                avgMeshUploadMs: 0,
                avgSculptMs: 0,
                lastSculptMs: 0,
                estimatedFps: 0,
                lastVisibleTiles: 0,
                lastCulledTiles: 0,
                lastLod0Count: 0,
                lastLod1Count: 0,
                lastLod2Count: 0,
                lastDrawnTriangles: 0,
                lastFullTriangles: 0,
                triangleReductionPct: 0,
                lastGpuUploadBytes: 0,
            });
        }

        let sumTotal = 0;
        let sumInterval = 0;
        let intervalSamples = 0;
        let sumGpu = 0;
        let gpuSamples = 0;
        let sumLod = 0;
        let sumUpload = 0;
        let sumSculpt = 0;
        let maxTotal = 0;

        for (let i = 0; i < n; i += 1) {
            const t = this._totalMs[i]!;
            this._scratchSort[i] = t;
            sumTotal += t;
            const iv = this._intervalMs[i]!;
            if (iv > 0) {
                sumInterval += iv;
                intervalSamples += 1;
            }
            const g = this._gpuMs[i]!;
            if (g >= 0) {
                sumGpu += g;
                gpuSamples += 1;
            }
            sumLod += this._lodMs[i]!;
            sumUpload += this._uploadMs[i]!;
            sumSculpt += this._sculptMs[i]!;
            if (t > maxTotal) maxTotal = t;
        }

        const view = this._scratchSort.subarray(0, n);
        view.sort();
        const p95Idx = Math.min(n - 1, Math.floor(n * 0.95));
        const avgFrameMs = sumTotal / n;
        const avgFrameIntervalMs = intervalSamples > 0 ? sumInterval / intervalSamples : 0;
        const avgGpuFrameMs = gpuSamples > 0 ? sumGpu / gpuSamples : null;
        const fpsDenom = avgFrameIntervalMs > 1e-4 ? avgFrameIntervalMs : avgFrameMs;
        const estimatedFps = fpsDenom > 1e-4 ? Math.min(999, 1000 / fpsDenom) : 999;
        const triReduction =
            this._lastFullTris > 0
                ? Math.max(0, (1 - this._lastDrawnTris / this._lastFullTris) * 100)
                : 0;

        return Object.freeze({
            sampleCount: n,
            avgFrameMs,
            p95FrameMs: view[p95Idx]!,
            maxFrameMs: maxTotal,
            avgFrameIntervalMs,
            avgGpuFrameMs,
            avgLodEvalMs: sumLod / n,
            avgMeshUploadMs: sumUpload / n,
            avgSculptMs: sumSculpt / n,
            lastSculptMs: this._lastSculptMs,
            estimatedFps,
            lastVisibleTiles: this._lastVisibleTiles,
            lastCulledTiles: this._lastCulledTiles,
            lastLod0Count: this._lastLod0,
            lastLod1Count: this._lastLod1,
            lastLod2Count: this._lastLod2,
            lastDrawnTriangles: this._lastDrawnTris,
            lastFullTriangles: this._lastFullTris,
            triangleReductionPct: triReduction,
            lastGpuUploadBytes: this._lastUploadBytes,
        });
    }
}
