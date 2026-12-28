export type TaskHandle = number & { readonly __taskHandleBrand: unique symbol };
export type TaskCallbackId = number & { readonly __taskCallbackIdBrand: unique symbol };
export type TaskScopeId = number;

export const INVALID_TASK_HANDLE = 0 as TaskHandle;

export type TaskPriority = 0 | 1 | 2 | 3;

export const TaskPriorityLevel = Object.freeze({
    Critical: 0 as TaskPriority,
    Gameplay: 1 as TaskPriority,
    AI: 2 as TaskPriority,
    Cosmetic: 3 as TaskPriority,
});

export type TaskCallback = (payload: number, scopeId: TaskScopeId) => void;

export type TaskOrdering = 'fifo' | 'lifo';

export interface TaskSchedulerOptions {
    /** Fixed resolution of each wheel bucket in milliseconds (default: 4ms). */
    readonly tickMs?: number;
    /** Number of buckets in the ring (rounded up to power of 2, default: 256 -> ~1.024s per revolution). */
    readonly wheelSize?: number;
    /** Initial pre-allocated slot capacity (grows automatically if exceeded, default: 1024). */
    readonly initialCapacity?: number;
    /** Optional per-frame execution budget in ms for non-critical priorities (default: Infinity). */
    readonly frameBudgetMs?: number;
    /** Optional execution order for tasks expiring on the same tick (default: 'fifo'). */
    readonly ordering?: TaskOrdering;
    /** Optional high-resolution clock source (default: performance.now). */
    readonly now?: () => number;
}

export interface ScheduleTaskOptions {
    readonly scopeId?: TaskScopeId;
    readonly priority?: TaskPriority;
    /** Repeat count: 1 = once (default), >1 = fixed count, 0 = infinite interval. */
    readonly repeat?: number;
    /** Interval in ms between repeats (defaults to delayMs). */
    readonly intervalMs?: number;
    /** Optional numeric payload passed to callback with zero closure allocation. */
    readonly payload?: number;
}

export interface TaskSchedulerStats {
    readonly activeCount: number;
    readonly deferredCount: number;
    readonly executedLastTick: number;
    readonly deferredLastTick: number;
    readonly capacity: number;
    readonly currentTick: number;
    readonly timeScale: number;
    readonly hitStopRemainingMs: number;
}

const INDEX_MASK = 0xffff;
const GENERATION_SHIFT = 16;

function nextPowerOfTwo(value: number): number {
    let n = 1;
    while (n < value) n <<= 1;
    return n;
}

/**
 * Data-oriented Timing Wheel TaskScheduler with SoA TypedArrays, generational
 * handles, zero-closure callback IDs, O(1) insert/cancel, intrusive per-scope
 * cancellation, frame-budgeted anti-spike deferral, and O(1) time-domain hit-stop.
 */
export class TaskScheduler {
    private readonly _tickMs: number;
    private readonly _wheelSize: number;
    private readonly _wheelMask: number;
    private readonly _now: () => number;
    private readonly _ordering: TaskOrdering;
    private _frameBudgetMs: number;

    private _timeScale = 1;
    private _hitStopRemainingMs = 0;
    private _accumulatorMs = 0;
    private _currentTick = 0;

    // Intrusive doubly-linked L1 (fine) and L2 (coarse) bucket heads and tails
    private readonly _buckets: Int32Array;
    private readonly _bucketTails: Int32Array;
    private readonly _coarseBuckets: Int32Array;
    private readonly _coarseTails: Int32Array;
    private _coarseTick = 0;
    private _coarseTicksSinceAdvance = 0;

    // SoA task storage (slot 0 is reserved as sentinel/invalid)
    private _capacity: number;
    private _active: Uint8Array;
    private _generation: Uint16Array;
    private _bucketOf: Int32Array;
    private _nextInBucket: Int32Array;
    private _prevInBucket: Int32Array;
    private _nextInScope: Int32Array;
    private _prevInScope: Int32Array;
    private _rounds: Int32Array;
    private _intervalMs: Float32Array;
    private _repeatLeft: Int32Array;
    private _priority: Uint8Array;
    private _callbackId: Uint16Array;
    private _scopeId: Int32Array;
    private _payload: Float64Array;

    // Free-slot stack
    private _freeStack: Int32Array;
    private _freeTop = 0;
    private _activeCount = 0;

    // Scope intrusive list heads (scopeId -> first slot index)
    private readonly _scopeHeads = new Map<TaskScopeId, number>();

    // Zero-closure callback registry
    private readonly _callbacks: TaskCallback[] = [];

    // Deferred ready queues per priority (ring/array of packed handles to avoid stale execution)
    private readonly _readyQueues: [number[], number[], number[], number[]] = [[], [], [], []];

    private _executedLastTick = 0;
    private _deferredLastTick = 0;

    constructor(options: TaskSchedulerOptions = {}) {
        this._tickMs = Math.max(0.5, options.tickMs ?? 4);
        this._wheelSize = nextPowerOfTwo(Math.max(16, options.wheelSize ?? 256));
        this._wheelMask = this._wheelSize - 1;
        this._frameBudgetMs = options.frameBudgetMs ?? Number.POSITIVE_INFINITY;
        this._ordering = options.ordering ?? 'fifo';
        this._now =
            options.now ??
            (typeof performance !== 'undefined' ? () => performance.now() : () => Date.now());

        this._buckets = new Int32Array(this._wheelSize);
        this._buckets.fill(-1);
        this._bucketTails = new Int32Array(this._wheelSize);
        this._bucketTails.fill(-1);
        this._coarseBuckets = new Int32Array(this._wheelSize);
        this._coarseBuckets.fill(-1);
        this._coarseTails = new Int32Array(this._wheelSize);
        this._coarseTails.fill(-1);

        const initial = Math.max(32, Math.min(INDEX_MASK, options.initialCapacity ?? 1024));
        this._capacity = initial;

        this._active = new Uint8Array(initial);
        this._generation = new Uint16Array(initial);
        this._bucketOf = new Int32Array(initial);
        this._nextInBucket = new Int32Array(initial);
        this._prevInBucket = new Int32Array(initial);
        this._nextInScope = new Int32Array(initial);
        this._prevInScope = new Int32Array(initial);
        this._rounds = new Int32Array(initial);
        this._intervalMs = new Float32Array(initial);
        this._repeatLeft = new Int32Array(initial);
        this._priority = new Uint8Array(initial);
        this._callbackId = new Uint16Array(initial);
        this._scopeId = new Int32Array(initial);
        this._payload = new Float64Array(initial);

        this._bucketOf.fill(-1);
        this._nextInBucket.fill(-1);
        this._prevInBucket.fill(-1);
        this._nextInScope.fill(-1);
        this._prevInScope.fill(-1);

        this._freeStack = new Int32Array(initial);
        // Slot 0 is reserved so handle === 0 is always invalid
        for (let i = initial - 1; i >= 1; i--) {
            this._freeStack[this._freeTop++] = i;
        }
    }

    get timeScale(): number {
        return this._timeScale;
    }

    set timeScale(value: number) {
        this._timeScale = Number.isFinite(value) && value >= 0 ? value : 1;
    }

    get frameBudgetMs(): number {
        return this._frameBudgetMs;
    }

    set frameBudgetMs(value: number) {
        this._frameBudgetMs = value > 0 ? value : Number.POSITIVE_INFINITY;
    }

    get activeCount(): number {
        return this._activeCount;
    }

    /** Freezes the entire timing wheel in O(1) for the given duration (hit-stop). */
    hitStop(durationMs: number): void {
        if (durationMs > this._hitStopRemainingMs) {
            this._hitStopRemainingMs = durationMs;
        }
    }

    /** Registers a reusable callback once at load time, returning a dense integer callbackId. */
    registerCallback(callback: TaskCallback): TaskCallbackId {
        const id = this._callbacks.length;
        if (id >= 0xffff) {
            throw new Error('TaskScheduler callback table overflow (max 65535 callbacks)');
        }
        this._callbacks.push(callback);
        return id as TaskCallbackId;
    }

    /** Schedules a zero-closure task in O(1) time. */
    after(
        delayMs: number,
        callbackId: TaskCallbackId,
        options: ScheduleTaskOptions = {}
    ): TaskHandle {
        if (callbackId < 0 || callbackId >= this._callbacks.length) {
            throw new Error(`Invalid TaskCallbackId: ${callbackId}`);
        }

        const slot = this._allocateSlot();
        const gen = ((this._generation[slot] + 1) & 0x7fff) || 1;
        this._generation[slot] = gen;
        this._active[slot] = 1;
        this._callbackId[slot] = callbackId;
        this._payload[slot] = options.payload ?? 0;
        this._priority[slot] = options.priority ?? TaskPriorityLevel.Gameplay;
        const repeat = options.repeat ?? 1;
        // 0 means infinite repeat; encode as -1 internally
        this._repeatLeft[slot] = repeat === 0 ? -1 : Math.max(1, repeat);
        this._intervalMs[slot] = Math.max(0, options.intervalMs ?? delayMs);

        const scopeId = options.scopeId ?? 0;
        this._scopeId[slot] = scopeId;
        if (scopeId !== 0) {
            this._linkIntoScope(slot, scopeId);
        }

        this._insertIntoWheel(slot, Math.max(0, delayMs));
        this._activeCount += 1;
        return (((gen << GENERATION_SHIFT) | slot) >>> 0) as TaskHandle;
    }

    /** Cancels a task in O(1). Safe with stale or invalid handles. */
    cancel(handle: TaskHandle): boolean {
        if (handle === INVALID_TASK_HANDLE) return false;
        const slot = handle & INDEX_MASK;
        const gen = handle >>> GENERATION_SHIFT;
        if (slot <= 0 || slot >= this._capacity) return false;
        if (this._active[slot] === 0 || this._generation[slot] !== gen) return false;

        this._freeSlot(slot);
        return true;
    }

    /** Cancels all active tasks belonging to a scope (e.g. destroyed Entity/Component). */
    cancelScope(scopeId: TaskScopeId): number {
        const initialHead = this._scopeHeads.get(scopeId);
        if (initialHead === undefined) return 0;

        let head: number = initialHead;
        let cancelled = 0;
        while (head !== -1) {
            const next: number = this._nextInScope[head];
            this._freeSlot(head);
            cancelled += 1;
            head = next;
        }
        this._scopeHeads.delete(scopeId);
        return cancelled;
    }

    /** Advances the timing wheel by deltaMs and executes ready tasks within frameBudgetMs. */
    step(deltaMs: number): void {
        this._executedLastTick = 0;
        this._deferredLastTick = 0;

        if (this._hitStopRemainingMs > 0) {
            this._hitStopRemainingMs = Math.max(0, this._hitStopRemainingMs - Math.max(0, deltaMs));
            return;
        }

        const scaledDelta = Math.max(0, deltaMs) * this._timeScale;
        this._accumulatorMs += scaledDelta;

        // 1. Collect expired L1 buckets and cascade L2 coarse wheel once per L1 revolution
        while (this._accumulatorMs >= this._tickMs) {
            this._accumulatorMs -= this._tickMs;
            this._currentTick += 1;
            this._coarseTicksSinceAdvance += 1;

            if (this._coarseTicksSinceAdvance >= this._wheelSize) {
                this._coarseTicksSinceAdvance = 0;
                this._coarseTick += 1;
                this._cascadeCoarseBucket(this._coarseTick & this._wheelMask);
            }

            const bucketIndex = this._currentTick & this._wheelMask;
            this._drainBucket(bucketIndex);
        }

        // 2. Drain ready queues respecting priority and frame budget
        const startTime = Number.isFinite(this._frameBudgetMs) ? this._now() : 0;

        for (let p = 0; p < 4; p++) {
            const queue = this._readyQueues[p];
            if (queue.length === 0) continue;

            let i = 0;
            while (i < queue.length) {
                // Critical tasks (p === 0) always execute immediately
                if (
                    p > 0 &&
                    Number.isFinite(this._frameBudgetMs) &&
                    this._now() - startTime >= this._frameBudgetMs
                ) {
                    break;
                }

                const handle = queue[i++];
                this._executeHandle(handle);
            }

            if (i > 0) {
                queue.splice(0, i);
            }
            this._deferredLastTick += queue.length;
        }
    }

    getStats(): TaskSchedulerStats {
        let deferredCount = 0;
        for (let p = 0; p < 4; p++) deferredCount += this._readyQueues[p].length;
        return {
            activeCount: this._activeCount,
            deferredCount,
            executedLastTick: this._executedLastTick,
            deferredLastTick: this._deferredLastTick,
            capacity: this._capacity,
            currentTick: this._currentTick,
            timeScale: this._timeScale,
            hitStopRemainingMs: this._hitStopRemainingMs,
        };
    }

    clear(): void {
        this._buckets.fill(-1);
        this._bucketTails.fill(-1);
        this._coarseBuckets.fill(-1);
        this._coarseTails.fill(-1);
        this._coarseTick = 0;
        this._coarseTicksSinceAdvance = 0;
        this._scopeHeads.clear();
        for (let p = 0; p < 4; p++) this._readyQueues[p].length = 0;
        this._active.fill(0);
        this._bucketOf.fill(-1);
        this._nextInBucket.fill(-1);
        this._prevInBucket.fill(-1);
        this._nextInScope.fill(-1);
        this._prevInScope.fill(-1);
        this._freeTop = 0;
        for (let i = this._capacity - 1; i >= 1; i--) {
            this._freeStack[this._freeTop++] = i;
        }
        this._activeCount = 0;
    }

    private _drainBucket(bucketIndex: number): void {
        let slot = this._buckets[bucketIndex];
        let newHead = -1;
        let newTail = -1;

        while (slot !== -1) {
            const next = this._nextInBucket[slot];
            if (this._rounds[slot] > 0) {
                this._rounds[slot] -= 1;
                // Keep in bucket preserving order
                this._nextInBucket[slot] = -1;
                this._prevInBucket[slot] = newTail;
                if (newTail !== -1) this._nextInBucket[newTail] = slot;
                else newHead = slot;
                newTail = slot;
            } else {
                // Unlink from bucket and enqueue handle for priority-ordered execution
                this._bucketOf[slot] = -1;
                this._nextInBucket[slot] = -1;
                this._prevInBucket[slot] = -1;
                const handle = ((this._generation[slot] << GENERATION_SHIFT) | slot) >>> 0;
                this._readyQueues[this._priority[slot]].push(handle);
            }
            slot = next;
        }

        this._buckets[bucketIndex] = newHead;
        this._bucketTails[bucketIndex] = newTail;
    }

    private _executeHandle(handle: number): void {
        const slot = handle & INDEX_MASK;
        const gen = handle >>> GENERATION_SHIFT;
        if (slot <= 0 || slot >= this._capacity) return;
        if (this._active[slot] === 0 || this._generation[slot] !== gen) return;

        const cb = this._callbacks[this._callbackId[slot]];
        const payload = this._payload[slot];
        const scopeId = this._scopeId[slot];
        const repeatLeft = this._repeatLeft[slot];

        if (repeatLeft === 1) {
            // Final run: release slot BEFORE callback so re-entrant scheduling stays clean
            this._freeSlot(slot);
        } else {
            if (repeatLeft > 1) {
                this._repeatLeft[slot] = repeatLeft - 1;
            }
            this._insertIntoWheel(slot, this._intervalMs[slot]);
        }

        this._executedLastTick += 1;
        cb(payload, scopeId);
    }

    /** Cascades due tasks from L2 coarse wheel down into L1 fine wheel without scanning far-future rounds. */
    private _cascadeCoarseBucket(coarseIndex: number): void {
        let slot = this._coarseBuckets[coarseIndex];
        let keepHead = -1;
        let keepTail = -1;

        while (slot !== -1) {
            const next = this._nextInBucket[slot];
            if (this._rounds[slot] > 0) {
                this._rounds[slot] -= 1;
                this._nextInBucket[slot] = -1;
                this._prevInBucket[slot] = keepTail;
                if (keepTail !== -1) this._nextInBucket[keepTail] = slot;
                else keepHead = slot;
                keepTail = slot;
            } else {
                // Move slot down into L1 fine wheel with its remaining sub-revolution offset
                this._bucketOf[slot] = -1;
                const fineTicks = Math.max(1, Math.round(this._intervalMs[slot] / this._tickMs) & this._wheelMask || 1);
                this._insertIntoFineBucket(slot, fineTicks);
            }
            slot = next;
        }

        this._coarseBuckets[coarseIndex] = keepHead;
        this._coarseTails[coarseIndex] = keepTail;
    }

    private _insertIntoWheel(slot: number, delayMs: number): void {
        const ticks = Math.max(1, Math.ceil(delayMs / this._tickMs));
        if (ticks <= this._wheelSize) {
            this._rounds[slot] = 0;
            this._insertIntoFineBucket(slot, ticks);
            return;
        }

        // Schedule into L2 coarse wheel so L1 never re-scans long-horizon tasks every revolution
        const coarseTicks = Math.floor((ticks - 1) / this._wheelSize);
        const coarseRounds = Math.floor((coarseTicks - 1) / this._wheelSize);
        const coarseBucket = (this._coarseTick + coarseTicks) & this._wheelMask;

        this._rounds[slot] = coarseRounds;
        // Encode coarse bucket index as negative (-2 - coarseBucket) so unlink knows which wheel owns it
        this._bucketOf[slot] = -2 - coarseBucket;

        if (this._ordering === 'fifo') {
            const tail = this._coarseTails[coarseBucket];
            this._nextInBucket[slot] = -1;
            this._prevInBucket[slot] = tail;
            if (tail !== -1) this._nextInBucket[tail] = slot;
            else this._coarseBuckets[coarseBucket] = slot;
            this._coarseTails[coarseBucket] = slot;
        } else {
            const head = this._coarseBuckets[coarseBucket];
            this._prevInBucket[slot] = -1;
            this._nextInBucket[slot] = head;
            if (head !== -1) this._prevInBucket[head] = slot;
            else this._coarseTails[coarseBucket] = slot;
            this._coarseBuckets[coarseBucket] = slot;
        }
    }

    private _insertIntoFineBucket(slot: number, ticks: number): void {
        const targetBucket = (this._currentTick + ticks) & this._wheelMask;
        this._bucketOf[slot] = targetBucket;

        if (this._ordering === 'fifo') {
            const tail = this._bucketTails[targetBucket];
            this._nextInBucket[slot] = -1;
            this._prevInBucket[slot] = tail;
            if (tail !== -1) this._nextInBucket[tail] = slot;
            else this._buckets[targetBucket] = slot;
            this._bucketTails[targetBucket] = slot;
        } else {
            const head = this._buckets[targetBucket];
            this._prevInBucket[slot] = -1;
            this._nextInBucket[slot] = head;
            if (head !== -1) this._prevInBucket[head] = slot;
            else this._bucketTails[targetBucket] = slot;
            this._buckets[targetBucket] = slot;
        }
    }

    private _unlinkFromBucket(slot: number): void {
        const encodedBucket = this._bucketOf[slot];
        if (encodedBucket === -1) return;

        const prev = this._prevInBucket[slot];
        const next = this._nextInBucket[slot];

        if (encodedBucket >= 0) {
            if (prev !== -1) this._nextInBucket[prev] = next;
            else this._buckets[encodedBucket] = next;
            if (next !== -1) this._prevInBucket[next] = prev;
            else this._bucketTails[encodedBucket] = prev;
        } else {
            const coarseBucket = -2 - encodedBucket;
            if (prev !== -1) this._nextInBucket[prev] = next;
            else this._coarseBuckets[coarseBucket] = next;
            if (next !== -1) this._prevInBucket[next] = prev;
            else this._coarseTails[coarseBucket] = prev;
        }

        this._bucketOf[slot] = -1;
        this._prevInBucket[slot] = -1;
        this._nextInBucket[slot] = -1;
    }

    private _linkIntoScope(slot: number, scopeId: TaskScopeId): void {
        const head = this._scopeHeads.get(scopeId) ?? -1;
        this._prevInScope[slot] = -1;
        this._nextInScope[slot] = head;
        if (head !== -1) this._prevInScope[head] = slot;
        this._scopeHeads.set(scopeId, slot);
    }

    private _unlinkFromScope(slot: number): void {
        const scopeId = this._scopeId[slot];
        if (scopeId === 0) return;

        const prev = this._prevInScope[slot];
        const next = this._nextInScope[slot];
        if (prev !== -1) this._nextInScope[prev] = next;
        else if (next !== -1) this._scopeHeads.set(scopeId, next);
        else this._scopeHeads.delete(scopeId);

        if (next !== -1) this._prevInScope[next] = prev;
        this._prevInScope[slot] = -1;
        this._nextInScope[slot] = -1;
        this._scopeId[slot] = 0;
    }

    private _freeSlot(slot: number): void {
        this._unlinkFromBucket(slot);
        this._unlinkFromScope(slot);
        this._active[slot] = 0;
        this._activeCount -= 1;
        this._freeStack[this._freeTop++] = slot;
    }

    private _allocateSlot(): number {
        if (this._freeTop === 0) {
            this._grow();
        }
        return this._freeStack[--this._freeTop];
    }

    private _grow(): void {
        const oldCap = this._capacity;
        const newCap = Math.min(INDEX_MASK, oldCap * 2);
        if (newCap <= oldCap) {
            throw new Error('TaskScheduler reached max slot capacity (65535 active tasks)');
        }
        const growTyped = <T extends Uint8Array | Uint16Array | Int32Array | Float32Array | Float64Array>(
            src: T,
            fillValue = 0
        ): T => {
            const next = new (src.constructor as new (len: number) => T)(newCap);
            if (fillValue !== 0) next.fill(fillValue);
            next.set(src);
            return next;
        };

        this._active = growTyped(this._active);
        this._generation = growTyped(this._generation);
        this._bucketOf = growTyped(this._bucketOf, -1);
        this._nextInBucket = growTyped(this._nextInBucket, -1);
        this._prevInBucket = growTyped(this._prevInBucket, -1);
        this._nextInScope = growTyped(this._nextInScope, -1);
        this._prevInScope = growTyped(this._prevInScope, -1);
        this._rounds = growTyped(this._rounds);
        this._intervalMs = growTyped(this._intervalMs);
        this._repeatLeft = growTyped(this._repeatLeft);
        this._priority = growTyped(this._priority);
        this._callbackId = growTyped(this._callbackId);
        this._scopeId = growTyped(this._scopeId);
        this._payload = growTyped(this._payload);

        const nextFree = new Int32Array(newCap);
        nextFree.set(this._freeStack);
        this._freeStack = nextFree;
        for (let i = newCap - 1; i >= oldCap; i--) {
            this._freeStack[this._freeTop++] = i;
        }
        this._capacity = newCap;
    }
}
