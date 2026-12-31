import { decodeWfzHeights, encodeWfzHeights } from '../codec/wfz-codec';
import {
    applyHydraulicErosion,
    applyThermalErosion,
    type HydraulicErosionOptions,
    type ThermalErosionOptions,
} from '../erosion/terrain-erosion';
import { TerrainError, TerrainErrorCode } from '../errors';
import {
    applyCorridorCarve,
    type CorridorControlPoint,
} from '../shaper/shaper-corridor';
import type { TerrainDescriptor, TerrainResolution, TerrainSplatResolution } from '../types';
import { collectTransferableBuffers } from './field-tile-pool';

/**
 * Typed, zero-copy transferable Web Worker bridge for heavy terrain jobs
 * (Hydraulic/Thermal Erosion, `.wfz` compression, and Spline Corridor carving).
 *
 * - In browsers with a live `Worker`, typed array buffers transfer across threads
 *   with zero memory copy (`postMessage(req, transferables)`).
 * - When no `Worker` is supplied (SSR, Node tests, or fallback), `TerrainWorkerClient`
 *   transparently executes `executeTerrainWorkerTask` asynchronously on the
 *   microtask queue with identical request/response contracts.
 */
export type TerrainWorkerTask =
    | {
          readonly kind: 'hydraulic-erosion';
          readonly heights: Float32Array;
          readonly descriptor: TerrainDescriptor;
          readonly options?: HydraulicErosionOptions;
      }
    | {
          readonly kind: 'thermal-erosion';
          readonly heights: Float32Array;
          readonly descriptor: TerrainDescriptor;
          readonly options?: ThermalErosionOptions;
      }
    | {
          readonly kind: 'wfz-encode';
          readonly heights: Float32Array;
          readonly resolution: TerrainResolution;
      }
    | {
          readonly kind: 'wfz-decode';
          readonly bytes: Uint8Array;
      }
    | {
          readonly kind: 'corridor-carve';
          readonly heights: Float32Array;
          readonly descriptor: TerrainDescriptor;
          readonly points: readonly CorridorControlPoint[];
          readonly halfWidth: number;
          readonly feather: number;
          readonly depthOffset?: number;
          readonly paintLayerIndex?: number;
          readonly splat?: Uint8Array;
          readonly splatResolution?: TerrainSplatResolution;
      };

export type TerrainWorkerResult =
    | { readonly kind: 'hydraulic-erosion'; readonly heights: Float32Array }
    | { readonly kind: 'thermal-erosion'; readonly heights: Float32Array }
    | { readonly kind: 'wfz-encode'; readonly bytes: Uint8Array }
    | { readonly kind: 'wfz-decode'; readonly heights: Float32Array; readonly resolution: TerrainResolution }
    | {
          readonly kind: 'corridor-carve';
          readonly heights: Float32Array;
          readonly splat?: Uint8Array;
          readonly modifiedVertices: number;
      };

export interface TerrainWorkerEnvelope {
    readonly id: number;
    readonly task: TerrainWorkerTask;
}

export type TerrainWorkerResponseEnvelope =
    | { readonly id: number; readonly ok: true; readonly result: TerrainWorkerResult }
    | { readonly id: number; readonly ok: false; readonly message: string };

/** Minimal Worker-like port interface (avoids DOM lib coupling). */
export interface TerrainWorkerPort {
    postMessage(message: unknown, transfer?: Transferable[]): void;
    addEventListener(type: 'message', listener: (event: { data: unknown }) => void): void;
    removeEventListener(type: 'message', listener: (event: { data: unknown }) => void): void;
    terminate?: () => void;
}

/**
 * Pure worker-side executor. Safe to call directly inside a Web Worker's
 * `onmessage` handler or inline in non-Worker environments.
 */
export const executeTerrainWorkerTask = async (
    task: TerrainWorkerTask
): Promise<{ readonly result: TerrainWorkerResult; readonly transferables: Transferable[] }> => {
    switch (task.kind) {
        case 'hydraulic-erosion': {
            applyHydraulicErosion(task.heights, task.descriptor, task.options);
            return {
                result: { kind: 'hydraulic-erosion', heights: task.heights },
                transferables: collectTransferableBuffers([task.heights]),
            };
        }
        case 'thermal-erosion': {
            applyThermalErosion(task.heights, task.descriptor, task.options);
            return {
                result: { kind: 'thermal-erosion', heights: task.heights },
                transferables: collectTransferableBuffers([task.heights]),
            };
        }
        case 'wfz-encode': {
            const bytes = await encodeWfzHeights(task.heights, task.resolution);
            return {
                result: { kind: 'wfz-encode', bytes },
                transferables: collectTransferableBuffers([bytes]),
            };
        }
        case 'wfz-decode': {
            const decoded = await decodeWfzHeights(task.bytes);
            return {
                result: {
                    kind: 'wfz-decode',
                    heights: decoded.heights,
                    resolution: decoded.resolution,
                },
                transferables: collectTransferableBuffers([decoded.heights]),
            };
        }
        case 'corridor-carve': {
            const modifiedVertices = applyCorridorCarve(task.heights, task.descriptor, {
                points: task.points,
                halfWidth: task.halfWidth,
                feather: task.feather,
                depthOffset: task.depthOffset,
                paintLayerIndex: task.paintLayerIndex,
                splat: task.splat,
                splatResolution: task.splatResolution,
            });
            const buffers: ArrayBufferView[] = [task.heights];
            if (task.splat) buffers.push(task.splat);
            return {
                result: {
                    kind: 'corridor-carve',
                    heights: task.heights,
                    splat: task.splat,
                    modifiedVertices,
                },
                transferables: collectTransferableBuffers(buffers),
            };
        }
    }
};

/** Extracts transferable buffers for a task request before `postMessage`. */
export const collectTaskTransferables = (task: TerrainWorkerTask): Transferable[] => {
    switch (task.kind) {
        case 'hydraulic-erosion':
        case 'thermal-erosion':
        case 'wfz-encode':
            return collectTransferableBuffers([task.heights]);
        case 'wfz-decode':
            return collectTransferableBuffers([task.bytes]);
        case 'corridor-carve': {
            const views: ArrayBufferView[] = [task.heights];
            if (task.splat) views.push(task.splat);
            return collectTransferableBuffers(views);
        }
    }
};

/**
 * Correlation-tracked RPC client for offloading heavy terrain jobs to a Worker
 * with zero-copy Transferables and automatic inline fallback.
 */
export class TerrainWorkerClient {
    private readonly _port: TerrainWorkerPort | null;
    private readonly _pending = new Map<
        number,
        { resolve: (result: TerrainWorkerResult) => void; reject: (err: Error) => void }
    >();
    private readonly _listener: (event: { data: unknown }) => void;
    private _nextId = 1;
    private _disposed = false;

    constructor(port?: TerrainWorkerPort | null) {
        this._port = port ?? null;
        this._listener = (event) => this._handleMessage(event.data);
        if (this._port) {
            this._port.addEventListener('message', this._listener);
        }
    }

    get isWorkerBacked(): boolean {
        return this._port !== null;
    }

    get pendingCount(): number {
        return this._pending.size;
    }

    async run<TKind extends TerrainWorkerTask['kind']>(
        task: Extract<TerrainWorkerTask, { kind: TKind }>
    ): Promise<Extract<TerrainWorkerResult, { kind: TKind }>> {
        if (this._disposed) {
            throw new TerrainError(
                'TerrainWorkerClient has been disposed.',
                TerrainErrorCode.VALIDATION_FAILED
            );
        }

        if (!this._port) {
            const { result } = await executeTerrainWorkerTask(task);
            return result as Extract<TerrainWorkerResult, { kind: TKind }>;
        }

        const id = this._nextId++;
        return new Promise<Extract<TerrainWorkerResult, { kind: TKind }>>((resolve, reject) => {
            this._pending.set(id, {
                resolve: (res) => resolve(res as Extract<TerrainWorkerResult, { kind: TKind }>),
                reject,
            });
            const envelope: TerrainWorkerEnvelope = { id, task };
            this._port!.postMessage(envelope, collectTaskTransferables(task));
        });
    }

    dispose(): void {
        if (this._disposed) return;
        this._disposed = true;
        if (this._port) {
            this._port.removeEventListener('message', this._listener);
            this._port.terminate?.();
        }
        const err = new TerrainError(
            'TerrainWorkerClient disposed while request was pending.',
            TerrainErrorCode.VALIDATION_FAILED
        );
        for (const pending of this._pending.values()) {
            pending.reject(err);
        }
        this._pending.clear();
    }

    private _handleMessage(raw: unknown): void {
        const msg = raw as TerrainWorkerResponseEnvelope | null;
        if (!msg || typeof msg.id !== 'number') return;
        const entry = this._pending.get(msg.id);
        if (!entry) return;
        this._pending.delete(msg.id);
        if (msg.ok) {
            entry.resolve(msg.result);
        } else {
            entry.reject(new TerrainError(msg.message, TerrainErrorCode.VALIDATION_FAILED));
        }
    }
}
