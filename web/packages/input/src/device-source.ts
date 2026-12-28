import type {
    CompiledInputActionHandle,
    InputDriverSource,
    InputFrame,
    InputMapAxisDef,
    InputMapButtonDef,
    InputMapSchema,
    InputMapVector2Def,
} from './input-map';

/**
 * Structural subset of `InputSystem` so `createDeviceInputSource` works with
 * any compatible input runtime without tight coupling.
 */
export interface DeviceInputSystemLike {
    isDown?(actionName: string): boolean;
    read(actionName: string): boolean | number | { readonly x: number; readonly y: number };
}

export interface DeviceInputSourceOptions<TSchema extends InputMapSchema> {
    /** Maps `InputMap` action names to `InputSystem` schema action names. */
    readonly bindings: {
        readonly [K in Extract<keyof TSchema, string>]?: string;
    };
}

/**
 * Bridges a live `InputSystem` (keyboard, mouse, touch, gamepad) directly into
 * a zero-GC `InputDriver<TSchema>` frame.
 */
export function createDeviceInputSource<TSchema extends InputMapSchema>(
    inputSystem: DeviceInputSystemLike,
    options: DeviceInputSourceOptions<TSchema>
): InputDriverSource<TSchema> {
    const bindings = options.bindings as Readonly<Record<string, string | undefined>>;

    return {
        kind: 'device',
        sample(frame: InputFrame<TSchema>): void {
            const list = frame.map.actionList;
            for (let i = 0; i < list.length; i++) {
                const action = list[i];
                const sourceName = bindings[action.name];
                if (!sourceName) continue;

                const value = inputSystem.read(sourceName);
                if (action.kind === 'button') {
                    const down =
                        typeof inputSystem.isDown === 'function'
                            ? inputSystem.isDown(sourceName)
                            : Boolean(value);
                    frame.setButton(
                        action as CompiledInputActionHandle<string, InputMapButtonDef>,
                        down
                    );
                } else if (action.kind === 'axis') {
                    frame.setAxis(
                        action as CompiledInputActionHandle<string, InputMapAxisDef>,
                        typeof value === 'number' ? value : 0
                    );
                } else {
                    const v = value as { readonly x?: number; readonly y?: number } | null;
                    frame.setVector2(
                        action as CompiledInputActionHandle<string, InputMapVector2Def>,
                        Number(v?.x ?? 0),
                        Number(v?.y ?? 0)
                    );
                }
            }
        },
    };
}
