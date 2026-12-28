export type SignalListener<T = void> = (payload: T) => void;
export type SignalUnsubscribe = () => void;

/**
 * Strongly-typed, zero-string Signal with a single-listener fast path and
 * optional deferred queue to prevent re-entrancy spikes during physics/ECS steps.
 */
export class Signal<T = void> {
    private _single: SignalListener<T> | null = null;
    private _listeners: SignalListener<T>[] | null = null;
    private _deferredQueue: T[] | null = null;
    private _count = 0;

    get listenerCount(): number {
        return this._count;
    }

    subscribe(listener: SignalListener<T>): SignalUnsubscribe {
        if (this._count === 0) {
            this._single = listener;
            this._count = 1;
        } else if (this._listeners === null) {
            this._listeners = [this._single!, listener];
            this._single = null;
            this._count = 2;
        } else {
            this._listeners.push(listener);
            this._count += 1;
        }

        let active = true;
        return () => {
            if (!active) return;
            active = false;
            this.unsubscribe(listener);
        };
    }

    unsubscribe(listener: SignalListener<T>): boolean {
        if (this._count === 0) return false;
        if (this._count === 1) {
            if (this._single !== listener) return false;
            this._single = null;
            this._count = 0;
            return true;
        }
        const list = this._listeners;
        if (!list) return false;
        const idx = list.indexOf(listener);
        if (idx === -1) return false;
        // Swap-remove not used so listener invocation order stays deterministic
        list.splice(idx, 1);
        this._count -= 1;
        if (this._count === 1) {
            this._single = list[0];
            this._listeners = null;
        }
        return true;
    }

    emit(payload: T): void {
        if (this._count === 0) return;
        if (this._single !== null) {
            this._single(payload);
            return;
        }
        const list = this._listeners;
        if (!list) return;
        // Snapshot length so listeners appended during emit wait for next emit
        const len = list.length;
        for (let i = 0; i < len; i++) {
            list[i]?.(payload);
        }
    }

    emitDeferred(payload: T): void {
        if (this._deferredQueue === null) {
            this._deferredQueue = [payload];
        } else {
            this._deferredQueue.push(payload);
        }
    }

    flushDeferred(): number {
        const queue = this._deferredQueue;
        if (!queue || queue.length === 0) return 0;
        const count = queue.length;
        for (let i = 0; i < count; i++) {
            this.emit(queue[i]);
        }
        queue.length = 0;
        return count;
    }

    clear(): void {
        this._single = null;
        this._listeners = null;
        this._deferredQueue = null;
        this._count = 0;
    }
}
