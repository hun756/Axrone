export type SweepAxis3D = 'x' | 'y' | 'z';

export interface ISweepBoxSource {
    collectLeafIds(out: number[]): number;
    getAABB(proxyId: number): {
        min: { x: number; y: number; z: number };
        max: { x: number; y: number; z: number };
    };
}

export class SweepAndPrune3D {
    private readonly _axis: SweepAxis3D;
    private _capacity = 256;
    private _lo = new Float64Array(256);
    private _hi = new Float64Array(256);
    private _firstMin = new Float64Array(256);
    private _firstMax = new Float64Array(256);
    private _secondMin = new Float64Array(256);
    private _secondMax = new Float64Array(256);
    private _liveStamp = new Int32Array(256);
    private _queuedStamp = new Int32Array(256);
    private _live = new Int32Array(256);
    private _liveCount = 0;
    private _order = new Int32Array(256);
    private _orderCount = 0;
    private _active = new Int32Array(256);
    private _leafScratch: number[] = [];
    private _stamp = 0;
    boxTests = 0;
    leafPairs = 0;

    constructor(axis: SweepAxis3D = 'x') {
        this._axis = axis;
    }

    get proxyCount(): number {
        return this._liveCount;
    }

    private _ensureCapacity(id: number): void {
        if (id < this._capacity) return;
        let next = this._capacity;
        while (next <= id) next *= 2;
        const nLo = new Float64Array(next); nLo.set(this._lo); this._lo = nLo;
        const nHi = new Float64Array(next); nHi.set(this._hi); this._hi = nHi;
        const nFMin = new Float64Array(next); nFMin.set(this._firstMin); this._firstMin = nFMin;
        const nFMax = new Float64Array(next); nFMax.set(this._firstMax); this._firstMax = nFMax;
        const nSMin = new Float64Array(next); nSMin.set(this._secondMin); this._secondMin = nSMin;
        const nSMax = new Float64Array(next); nSMax.set(this._secondMax); this._secondMax = nSMax;
        const nLiveStamp = new Int32Array(next); nLiveStamp.set(this._liveStamp); this._liveStamp = nLiveStamp;
        const nQueuedStamp = new Int32Array(next); nQueuedStamp.set(this._queuedStamp); this._queuedStamp = nQueuedStamp;
        const nLive = new Int32Array(next); nLive.set(this._live); this._live = nLive;
        const nOrder = new Int32Array(next); nOrder.set(this._order); this._order = nOrder;
        const nActive = new Int32Array(next); nActive.set(this._active); this._active = nActive;
        this._capacity = next;
    }

    sync(source: ISweepBoxSource): number {
        const stamp = ++this._stamp;
        const ids = this._leafScratch;
        const count = source.collectLeafIds(ids);

        let liveCount = 0;
        const axis = this._axis;

        for (let i = 0; i < count; i++) {
            const id = ids[i];
            this._ensureCapacity(id);
            if (this._liveStamp[id] === stamp) continue;
            this._liveStamp[id] = stamp;
            this._live[liveCount++] = id;
            const box = source.getAABB(id);
            if (axis === 'x') {
                this._lo[id] = box.min.x;
                this._hi[id] = box.max.x;
                this._firstMin[id] = box.min.y;
                this._firstMax[id] = box.max.y;
                this._secondMin[id] = box.min.z;
                this._secondMax[id] = box.max.z;
            } else if (axis === 'y') {
                this._lo[id] = box.min.y;
                this._hi[id] = box.max.y;
                this._firstMin[id] = box.min.x;
                this._firstMax[id] = box.max.x;
                this._secondMin[id] = box.min.z;
                this._secondMax[id] = box.max.z;
            } else {
                this._lo[id] = box.min.z;
                this._hi[id] = box.max.z;
                this._firstMin[id] = box.min.x;
                this._firstMax[id] = box.max.x;
                this._secondMin[id] = box.min.y;
                this._secondMax[id] = box.max.y;
            }
        }
        this._liveCount = liveCount;

        const order = this._order;
        const marked = this._liveStamp;
        const queued = this._queuedStamp;
        const live = this._live;
        let write = 0;
        for (let r = 0, n = this._orderCount; r < n; r++) {
            const id = order[r];
            if (marked[id] !== stamp || queued[id] === stamp) continue;
            queued[id] = stamp;
            order[write++] = id;
        }
        for (let r = 0; r < liveCount; r++) {
            const id = live[r];
            if (queued[id] === stamp) continue;
            queued[id] = stamp;
            order[write++] = id;
        }
        this._orderCount = write;

        const lo = this._lo;
        for (let i = 1; i < write; i++) {
            const moving = order[i];
            const key = lo[moving];
            let j = i - 1;
            while (j >= 0 && lo[order[j]] > key) {
                order[j + 1] = order[j];
                j--;
            }
            order[j + 1] = moving;
        }

        return write;
    }

    queryPairs(callback: (proxyIdA: number, proxyIdB: number) => boolean): void {
        this.boxTests = 0;
        this.leafPairs = 0;
        const order = this._order;
        const active = this._active;
        const lo = this._lo;
        const hi = this._hi;
        const firstMin = this._firstMin;
        const firstMax = this._firstMax;
        const secondMin = this._secondMin;
        const secondMax = this._secondMax;
        let n = 0;

        for (let i = 0, len = this._orderCount; i < len; i++) {
            const b = order[i];
            const bLo = lo[b];
            let w = 0;
            for (let j = 0; j < n; j++) {
                const a = active[j];
                if (hi[a] < bLo) continue;
                active[w++] = a;
            }
            n = w;

            const bFirstMin = firstMin[b];
            const bFirstMax = firstMax[b];
            const bSecondMin = secondMin[b];
            const bSecondMax = secondMax[b];
            for (let j = 0; j < n; j++) {
                const a = active[j];
                this.boxTests++;
                if (bFirstMin > firstMax[a] || bFirstMax < firstMin[a]) continue;
                if (bSecondMin > secondMax[a] || bSecondMax < secondMin[a]) continue;
                this.leafPairs++;
                if (!callback(a, b)) return;
            }
            active[n++] = b;
        }
    }
}
