import type {
    CompiledInputActionHandle,
    CompiledInputMap,
    InputFrame,
    InputMapButtonDef,
    InputMapSchema,
} from './input-map';

export interface ChordBindingDef {
    /** Two or more button action names that must all be held/pressed within windowMs. */
    readonly actions: readonly string[];
    /** Maximum time delta in ms between button presses (default: 100ms). */
    readonly windowMs?: number;
}

export interface SequenceBindingDef {
    /** Ordered list of button action names (e.g. ['down', 'right', 'attack']). */
    readonly steps: readonly string[];
    /** Maximum total time window in ms between consecutive steps (default: 350ms). */
    readonly windowMs?: number;
}

interface CompiledChord {
    readonly name: string;
    readonly handles: readonly CompiledInputActionHandle<string, InputMapButtonDef>[];
    readonly windowMs: number;
    active: boolean;
    triggered: boolean;
    firstPressMs: number;
}

interface CompiledSequence {
    readonly name: string;
    readonly handles: readonly CompiledInputActionHandle<string, InputMapButtonDef>[];
    readonly windowMs: number;
    cursor: number;
    elapsedSinceStepMs: number;
    triggered: boolean;
}

/**
 * Evaluates zero-GC chord and fighting-game-style input sequence matchers
 * directly against a compiled `InputFrame`'s bitmasks.
 */
export class CompoundInputEvaluator<TSchema extends InputMapSchema = InputMapSchema> {
    private readonly _chords = new Map<string, CompiledChord>();
    private readonly _sequences = new Map<string, CompiledSequence>();
    private readonly _chordList: CompiledChord[] = [];
    private readonly _sequenceList: CompiledSequence[] = [];
    private _clockMs = 0;

    constructor(
        map: CompiledInputMap<TSchema>,
        options: {
            readonly chords?: Readonly<Record<string, ChordBindingDef>>;
            readonly sequences?: Readonly<Record<string, SequenceBindingDef>>;
        } = {}
    ) {
        const actions = map.actions as Readonly<Record<string, CompiledInputActionHandle>>;

        if (options.chords) {
            for (const [name, def] of Object.entries(options.chords)) {
                const handles = def.actions
                    .map((n) => actions[n])
                    .filter((h): h is CompiledInputActionHandle<string, InputMapButtonDef> =>
                        Boolean(h && h.kind === 'button')
                    );
                if (handles.length < 2) continue;
                const compiled: CompiledChord = {
                    name,
                    handles,
                    windowMs: Math.max(0, def.windowMs ?? 100),
                    active: false,
                    triggered: false,
                    firstPressMs: -Infinity,
                };
                this._chords.set(name, compiled);
                this._chordList.push(compiled);
            }
        }

        if (options.sequences) {
            for (const [name, def] of Object.entries(options.sequences)) {
                const handles = def.steps
                    .map((n) => actions[n])
                    .filter((h): h is CompiledInputActionHandle<string, InputMapButtonDef> =>
                        Boolean(h && h.kind === 'button')
                    );
                if (handles.length < 2) continue;
                const compiled: CompiledSequence = {
                    name,
                    handles,
                    windowMs: Math.max(1, def.windowMs ?? 350),
                    cursor: 0,
                    elapsedSinceStepMs: 0,
                    triggered: false,
                };
                this._sequences.set(name, compiled);
                this._sequenceList.push(compiled);
            }
        }
    }

    evaluate(frame: InputFrame<TSchema>, deltaMs: number): void {
        this._clockMs += Math.max(0, deltaMs);

        for (let i = 0; i < this._chordList.length; i++) {
            const chord = this._chordList[i];
            chord.triggered = false;

            let allDown = true;
            let anyPressed = false;
            for (let j = 0; j < chord.handles.length; j++) {
                const h = chord.handles[j];
                if (!frame.isDown(h)) allDown = false;
                if (frame.isPressed(h)) anyPressed = true;
            }

            if (anyPressed && chord.firstPressMs === -Infinity) {
                chord.firstPressMs = this._clockMs;
            }

            const withinWindow =
                chord.windowMs === 0 || this._clockMs - chord.firstPressMs <= chord.windowMs;
            const nowActive = allDown && (chord.active || withinWindow);

            if (nowActive && !chord.active) {
                chord.triggered = true;
            }
            chord.active = nowActive;

            if (!allDown && !anyPressed) {
                chord.firstPressMs = -Infinity;
            }
        }

        for (let i = 0; i < this._sequenceList.length; i++) {
            const seq = this._sequenceList[i];
            seq.triggered = false;

            if (seq.cursor > 0) {
                seq.elapsedSinceStepMs += Math.max(0, deltaMs);
                if (seq.elapsedSinceStepMs > seq.windowMs) {
                    seq.cursor = 0;
                    seq.elapsedSinceStepMs = 0;
                }
            }

            const expected = seq.handles[seq.cursor];
            if (frame.isPressed(expected)) {
                seq.cursor += 1;
                seq.elapsedSinceStepMs = 0;
                if (seq.cursor >= seq.handles.length) {
                    seq.triggered = true;
                    seq.cursor = 0;
                }
            }
        }
    }

    isChordActive(name: string): boolean {
        return this._chords.get(name)?.active ?? false;
    }

    isChordTriggered(name: string): boolean {
        return this._chords.get(name)?.triggered ?? false;
    }

    isSequenceTriggered(name: string): boolean {
        return this._sequences.get(name)?.triggered ?? false;
    }

    reset(): void {
        this._clockMs = 0;
        for (let i = 0; i < this._chordList.length; i++) {
            const c = this._chordList[i];
            c.active = false;
            c.triggered = false;
            c.firstPressMs = -Infinity;
        }
        for (let i = 0; i < this._sequenceList.length; i++) {
            const s = this._sequenceList[i];
            s.cursor = 0;
            s.elapsedSinceStepMs = 0;
            s.triggered = false;
        }
    }
}
