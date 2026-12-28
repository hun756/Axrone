import type { IVec2Like } from '@axrone/numeric';

export type InputMapActionKind = 'button' | 'axis' | 'vector2';

export interface InputMapButtonDef {
    readonly kind: 'button';
    /** Input buffering window in milliseconds (0 disables buffering). */
    readonly bufferMs?: number;
    /** Minimum cooldown in milliseconds after activation. */
    readonly cooldownMs?: number;
    /** Optional default control label/path for prompt resolution. */
    readonly defaultBinding?: string;
}

export interface InputMapAxisDef {
    readonly kind: 'axis';
    readonly deadzone?: number;
    readonly defaultBinding?: string;
}

export interface InputMapVector2Def {
    readonly kind: 'vector2';
    readonly normalize?: boolean;
    readonly deadzone?: number;
    readonly defaultBinding?: string;
}

export type InputMapActionDef = InputMapButtonDef | InputMapAxisDef | InputMapVector2Def;
export type InputMapSchema = Readonly<Record<string, InputMapActionDef>>;

export interface CompiledInputActionHandle<
    TName extends string = string,
    TDef extends InputMapActionDef = InputMapActionDef,
> {
    readonly mapId: string;
    readonly name: TName;
    readonly kind: TDef['kind'];
    /** Dense button bit index (0..N-1) for buttons, or -1 otherwise. */
    readonly buttonIndex: number;
    /** Word index inside Uint32Array bitmask for buttons, or -1 otherwise. */
    readonly wordIndex: number;
    /** Bit mask inside Uint32Array word for buttons, or 0 otherwise. */
    readonly bitMask: number;
    /** Start slot index inside Float32Array axes buffer for axis/vector2, or -1 otherwise. */
    readonly axisOffset: number;
    readonly bufferMs: number;
    readonly cooldownMs: number;
    readonly normalize: boolean;
    readonly deadzone: number;
    readonly defaultBinding?: string;
}

export type InputMapActions<TSchema extends InputMapSchema> = {
    readonly [K in Extract<keyof TSchema, string>]: CompiledInputActionHandle<K, TSchema[K]>;
};

export interface InputMapFrameValues<TSchema extends InputMapSchema> {
    readonly [K: string]: boolean | number | IVec2Like | undefined;
}

export type TypedInputMapFramePatch<TSchema extends InputMapSchema> = {
    readonly [K in Extract<keyof TSchema, string>]?: TSchema[K] extends InputMapButtonDef
        ? boolean
        : TSchema[K] extends InputMapAxisDef
          ? number
          : IVec2Like;
};

export interface SerializedInputFrame {
    readonly mapId: string;
    readonly buttonWords: number;
    readonly axisSlots: number;
    readonly buttonsDown: number[];
    readonly buttonsPressed: number[];
    readonly buttonsReleased: number[];
    readonly axes: number[];
}

export interface CompiledInputMap<TSchema extends InputMapSchema = InputMapSchema> {
    readonly id: string;
    readonly schema: TSchema;
    readonly actions: InputMapActions<TSchema>;
    readonly actionList: readonly CompiledInputActionHandle[];
    readonly buttonCount: number;
    readonly buttonWords: number;
    readonly axisSlotCount: number;
    /** Creates a zero-GC reusable InputFrame bound to this schema. */
    createFrame(): InputFrame<TSchema>;
    /** Convenience factory for tests, replays, and synthetic drivers. */
    frame(patch?: TypedInputMapFramePatch<TSchema>): InputFrame<TSchema>;
}

/**
 * Compiles a declarative input map schema into dense integer slot indices and
 * bitmasks once at load time. Runtime reads/writes are O(1) TypedArray ops
 * with zero string hashing and zero heap allocation.
 */
export function defineInputMap<const TSchema extends InputMapSchema>(
    id: string,
    schema: TSchema
): CompiledInputMap<TSchema> {
    let buttonCount = 0;
    let axisSlotCount = 0;
    const actionsRecord: Record<string, CompiledInputActionHandle> = {};
    const actionList: CompiledInputActionHandle[] = [];

    for (const key of Object.keys(schema)) {
        const def = schema[key];
        let handle: CompiledInputActionHandle;

        if (def.kind === 'button') {
            const buttonIndex = buttonCount++;
            const wordIndex = buttonIndex >>> 5;
            const bitMask = (1 << (buttonIndex & 31)) >>> 0;
            handle = Object.freeze({
                mapId: id,
                name: key,
                kind: 'button' as const,
                buttonIndex,
                wordIndex,
                bitMask,
                axisOffset: -1,
                bufferMs: Math.max(0, def.bufferMs ?? 0),
                cooldownMs: Math.max(0, def.cooldownMs ?? 0),
                normalize: false,
                deadzone: 0,
                defaultBinding: def.defaultBinding,
            });
        } else if (def.kind === 'axis') {
            const axisOffset = axisSlotCount;
            axisSlotCount += 1;
            handle = Object.freeze({
                mapId: id,
                name: key,
                kind: 'axis' as const,
                buttonIndex: -1,
                wordIndex: -1,
                bitMask: 0,
                axisOffset,
                bufferMs: 0,
                cooldownMs: 0,
                normalize: false,
                deadzone: Math.max(0, def.deadzone ?? 0),
                defaultBinding: def.defaultBinding,
            });
        } else {
            const axisOffset = axisSlotCount;
            axisSlotCount += 2;
            handle = Object.freeze({
                mapId: id,
                name: key,
                kind: 'vector2' as const,
                buttonIndex: -1,
                wordIndex: -1,
                bitMask: 0,
                axisOffset,
                bufferMs: 0,
                cooldownMs: 0,
                normalize: def.normalize ?? false,
                deadzone: Math.max(0, def.deadzone ?? 0),
                defaultBinding: def.defaultBinding,
            });
        }

        actionsRecord[key] = handle;
        actionList.push(handle);
    }

    const buttonWords = Math.max(1, Math.ceil(buttonCount / 32));
    const frozenActions = Object.freeze(actionsRecord) as InputMapActions<TSchema>;
    const frozenList = Object.freeze(actionList);

    const compiled: CompiledInputMap<TSchema> = {
        id,
        schema,
        actions: frozenActions,
        actionList: frozenList,
        buttonCount,
        buttonWords,
        axisSlotCount,
        createFrame(): InputFrame<TSchema> {
            return new InputFrame<TSchema>(compiled);
        },
        frame(patch?: TypedInputMapFramePatch<TSchema>): InputFrame<TSchema> {
            const f = new InputFrame<TSchema>(compiled);
            if (patch) {
                f.applyPatch(patch);
            }
            return f;
        },
    };

    return Object.freeze(compiled);
}

/**
 * Bitpacked, zero-allocation input snapshot aligned with fixedUpdate ticks.
 * Buttons live in Uint32Array bitmasks; axes and vectors live in Float32Array.
 */
export class InputFrame<TSchema extends InputMapSchema = InputMapSchema> {
    public readonly map: CompiledInputMap<TSchema>;
    public readonly buttonsDown: Uint32Array;
    public readonly buttonsPressed: Uint32Array;
    public readonly buttonsReleased: Uint32Array;
    public readonly bufferRemainingMs: Float32Array;
    public readonly cooldownRemainingMs: Float32Array;
    public readonly axes: Float32Array;
    public tick = 0;

    constructor(map: CompiledInputMap<TSchema>) {
        this.map = map;
        this.buttonsDown = new Uint32Array(map.buttonWords);
        this.buttonsPressed = new Uint32Array(map.buttonWords);
        this.buttonsReleased = new Uint32Array(map.buttonWords);
        this.bufferRemainingMs = new Float32Array(map.buttonCount);
        this.cooldownRemainingMs = new Float32Array(map.buttonCount);
        this.axes = new Float32Array(map.axisSlotCount);
    }

    /** Advances buffer and cooldown timers by deltaMs (deterministic fixedUpdate step). */
    advanceTimers(deltaMs: number): void {
        if (deltaMs <= 0) return;
        const buffers = this.bufferRemainingMs;
        const cooldowns = this.cooldownRemainingMs;
        for (let i = 0; i < buffers.length; i++) {
            const b = buffers[i] - deltaMs;
            buffers[i] = b > 0 ? b : 0;
            const c = cooldowns[i] - deltaMs;
            cooldowns[i] = c > 0 ? c : 0;
        }
    }

    /** Sets a button's current pressed state, latching edge transitions. */
    setButton(action: CompiledInputActionHandle<string, InputMapButtonDef>, down: boolean): void {
        const w = action.wordIndex;
        const mask = action.bitMask;
        const wasDown = (this.buttonsDown[w] & mask) !== 0;

        if (down) {
            this.buttonsDown[w] |= mask;
            if (!wasDown) {
                this.buttonsPressed[w] |= mask;
                if (action.bufferMs > 0) {
                    this.bufferRemainingMs[action.buttonIndex] = action.bufferMs;
                }
            }
        } else {
            this.buttonsDown[w] &= ~mask;
            if (wasDown) {
                this.buttonsReleased[w] |= mask;
            }
        }
    }

    setAxis(action: CompiledInputActionHandle<string, InputMapAxisDef>, value: number): void {
        const v = Math.abs(value) < action.deadzone ? 0 : value;
        this.axes[action.axisOffset] = v;
    }

    setVector2(
        action: CompiledInputActionHandle<string, InputMapVector2Def>,
        x: number,
        y: number
    ): void {
        let vx = x;
        let vy = y;
        const lenSq = vx * vx + vy * vy;
        if (action.deadzone > 0 && lenSq < action.deadzone * action.deadzone) {
            vx = 0;
            vy = 0;
        } else if (action.normalize && lenSq > 1e-12) {
            const invLen = 1 / Math.sqrt(lenSq);
            if (lenSq > 1 || action.normalize) {
                vx *= invLen;
                vy *= invLen;
            }
        }
        this.axes[action.axisOffset] = vx;
        this.axes[action.axisOffset + 1] = vy;
    }

    isDown(action: CompiledInputActionHandle<string, InputMapButtonDef>): boolean {
        return (this.buttonsDown[action.wordIndex] & action.bitMask) !== 0;
    }

    isPressed(action: CompiledInputActionHandle<string, InputMapButtonDef>): boolean {
        return (this.buttonsPressed[action.wordIndex] & action.bitMask) !== 0;
    }

    isReleased(action: CompiledInputActionHandle<string, InputMapButtonDef>): boolean {
        return (this.buttonsReleased[action.wordIndex] & action.bitMask) !== 0;
    }

    /** True when action was pressed recently within its declared bufferMs window and not on cooldown. */
    hasBuffered(action: CompiledInputActionHandle<string, InputMapButtonDef>): boolean {
        const idx = action.buttonIndex;
        return (
            this.cooldownRemainingMs[idx] <= 0 &&
            (this.isPressed(action) || this.bufferRemainingMs[idx] > 0)
        );
    }

    /**
     * Consumes a buffered press (and arms cooldownMs if configured).
     * Returns true if the press was available and consumed.
     */
    consumeBuffer(action: CompiledInputActionHandle<string, InputMapButtonDef>): boolean {
        const idx = action.buttonIndex;
        if (this.cooldownRemainingMs[idx] > 0) return false;

        const pressed = this.isPressed(action);
        const buffered = this.bufferRemainingMs[idx] > 0;
        if (!pressed && !buffered) return false;

        this.bufferRemainingMs[idx] = 0;
        this.buttonsPressed[action.wordIndex] &= ~action.bitMask;
        if (action.cooldownMs > 0) {
            this.cooldownRemainingMs[idx] = action.cooldownMs;
        }
        return true;
    }

    readAxis(action: CompiledInputActionHandle<string, InputMapAxisDef>): number {
        return this.axes[action.axisOffset];
    }

    /** Zero-allocation read into a caller-provided mutable Vec2-like object. */
    readVector2Into<T extends { x: number; y: number }>(
        action: CompiledInputActionHandle<string, InputMapVector2Def>,
        out: T
    ): T {
        out.x = this.axes[action.axisOffset];
        out.y = this.axes[action.axisOffset + 1];
        return out;
    }

    applyPatch(patch: TypedInputMapFramePatch<TSchema>): void {
        const list = this.map.actionList;
        const record = patch as InputMapFrameValues<TSchema>;
        for (let i = 0; i < list.length; i++) {
            const action = list[i];
            const val = record[action.name];
            if (val === undefined) continue;

            if (action.kind === 'button') {
                this.setButton(
                    action as CompiledInputActionHandle<string, InputMapButtonDef>,
                    Boolean(val)
                );
            } else if (action.kind === 'axis') {
                this.setAxis(
                    action as CompiledInputActionHandle<string, InputMapAxisDef>,
                    Number(val)
                );
            } else {
                const v = val as IVec2Like;
                this.setVector2(
                    action as CompiledInputActionHandle<string, InputMapVector2Def>,
                    v.x,
                    v.y
                );
            }
        }
    }

    /** Clears per-tick pressed/released latches while preserving held buttons, buffers, and cooldowns. */
    clearTransients(): void {
        this.buttonsPressed.fill(0);
        this.buttonsReleased.fill(0);
    }

    reset(): void {
        this.buttonsDown.fill(0);
        this.buttonsPressed.fill(0);
        this.buttonsReleased.fill(0);
        this.bufferRemainingMs.fill(0);
        this.cooldownRemainingMs.fill(0);
        this.axes.fill(0);
        this.tick = 0;
    }

    copyFrom(other: InputFrame<TSchema>): void {
        this.buttonsDown.set(other.buttonsDown);
        this.buttonsPressed.set(other.buttonsPressed);
        this.buttonsReleased.set(other.buttonsReleased);
        this.bufferRemainingMs.set(other.bufferRemainingMs);
        this.cooldownRemainingMs.set(other.cooldownRemainingMs);
        this.axes.set(other.axes);
        this.tick = other.tick;
    }

    serialize(): SerializedInputFrame {
        return {
            mapId: this.map.id,
            buttonWords: this.map.buttonWords,
            axisSlots: this.map.axisSlotCount,
            buttonsDown: Array.from(this.buttonsDown),
            buttonsPressed: Array.from(this.buttonsPressed),
            buttonsReleased: Array.from(this.buttonsReleased),
            axes: Array.from(this.axes),
        };
    }

    deserialize(data: SerializedInputFrame): void {
        if (data.mapId !== this.map.id) {
            throw new Error(`InputFrame map mismatch: expected '${this.map.id}', got '${data.mapId}'`);
        }
        this.buttonsDown.set(data.buttonsDown);
        this.buttonsPressed.set(data.buttonsPressed);
        this.buttonsReleased.set(data.buttonsReleased);
        this.axes.set(data.axes);
    }
}

export interface InputDriverSource<TSchema extends InputMapSchema> {
    readonly kind: 'device' | 'ai' | 'replay' | 'synthetic';
    /** Writes the latest input state directly into the driver's pre-allocated frame (zero GC). */
    sample(frame: InputFrame<TSchema>, deltaMs: number): void;
}

/**
 * Decouples gameplay scripts from hardware. The exact same script works with
 * keyboard/gamepad, local co-op players, AI planners, replay recordings, and unit tests.
 */
export class InputDriver<TSchema extends InputMapSchema = InputMapSchema> {
    public readonly map: CompiledInputMap<TSchema>;
    public readonly frame: InputFrame<TSchema>;
    private _source: InputDriverSource<TSchema>;
    private _suspended = false;

    constructor(map: CompiledInputMap<TSchema>, source: InputDriverSource<TSchema>) {
        this.map = map;
        this.frame = map.createFrame();
        this._source = source;
    }

    get source(): InputDriverSource<TSchema> {
        return this._source;
    }

    get suspended(): boolean {
        return this._suspended;
    }

    setSource(source: InputDriverSource<TSchema>): void {
        this._source = source;
    }

    /** Suspends input (e.g. pause/menu context opened) and clears held/transient states safely. */
    suspend(): void {
        if (this._suspended) return;
        this._suspended = true;
        this.frame.reset();
    }

    resume(): void {
        this._suspended = false;
    }

    step(deltaMs: number): InputFrame<TSchema> {
        this.frame.clearTransients();
        if (this._suspended) return this.frame;
        this.frame.advanceTimers(deltaMs);
        this.frame.tick += 1;
        this._source.sample(this.frame, deltaMs);
        return this.frame;
    }
}

export function createSyntheticInputSource<TSchema extends InputMapSchema>(
    sampleFn: (frame: InputFrame<TSchema>, deltaMs: number) => void
): InputDriverSource<TSchema> {
    return {
        kind: 'synthetic',
        sample: sampleFn,
    };
}

export function createAIInputSource<TSchema extends InputMapSchema>(
    sampleFn: (frame: InputFrame<TSchema>, deltaMs: number) => void
): InputDriverSource<TSchema> {
    return {
        kind: 'ai',
        sample: sampleFn,
    };
}

export function createReplayInputSource<TSchema extends InputMapSchema>(
    frames: readonly SerializedInputFrame[]
): InputDriverSource<TSchema> & { readonly cursor: number; rewind(): void } {
    let cursor = 0;
    return {
        kind: 'replay',
        get cursor() {
            return cursor;
        },
        rewind() {
            cursor = 0;
        },
        sample(targetFrame: InputFrame<TSchema>) {
            if (cursor >= frames.length) {
                targetFrame.reset();
                return;
            }
            targetFrame.deserialize(frames[cursor++]);
        },
    };
}
