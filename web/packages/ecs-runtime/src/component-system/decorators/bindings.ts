import type { ComponentType } from '../types/component';

export interface InputActionBindingMetadata {
    readonly methodKey: string;
    readonly mapId: string;
    readonly actionName: string;
    readonly phase: 'started' | 'performed' | 'canceled';
    readonly consumeBuffer: boolean;
}

export interface InputFieldBindingMetadata {
    readonly propertyKey: string;
    readonly mapId: string;
    readonly actionName: string;
}

export interface UseInputMapMetadata {
    readonly mapId: string;
    readonly priority: number;
    readonly capture: 'none' | 'used';
}

export interface ScheduledTaskMetadata {
    readonly methodKey: string;
    readonly taskId: number;
}

interface ActionHandleLike {
    readonly mapId: string;
    readonly name: string;
}

interface InputMapLike {
    readonly id: string;
}

const useInputMapStore = new WeakMap<ComponentType, UseInputMapMetadata[]>();
const onInputStore = new WeakMap<object, InputActionBindingMetadata[]>();
const inputFieldStore = new WeakMap<object, InputFieldBindingMetadata[]>();
const scheduledTaskStore = new WeakMap<object, ScheduledTaskMetadata[]>();

/**
 * Declares that a Component consumes a CompiledInputMap with the given context
 * priority and capture semantics. Metadata is resolved once at load time.
 */
export function useInputMap(
    map: InputMapLike,
    options: { readonly priority?: number; readonly capture?: 'none' | 'used' } = {}
): <T extends ComponentType>(target: T) => T {
    return (target) => {
        const list = useInputMapStore.get(target) ?? [];
        list.push({
            mapId: map.id,
            priority: options.priority ?? 0,
            capture: options.capture ?? 'none',
        });
        useInputMapStore.set(target, list);
        return target;
    };
}

/** Binds a component field directly to a typed input action handle. */
export function input(
    action: ActionHandleLike
): (target: object, propertyKey: string | symbol) => void {
    return (target, propertyKey) => {
        if (typeof propertyKey !== 'string') return;
        const list = inputFieldStore.get(target) ?? [];
        list.push({
            propertyKey,
            mapId: action.mapId,
            actionName: action.name,
        });
        inputFieldStore.set(target, list);
    };
}

/** Binds a component method directly to a typed input action handle. */
export function onInput(
    action: ActionHandleLike,
    options: { readonly phase?: 'started' | 'performed' | 'canceled'; readonly consumeBuffer?: boolean } = {}
): (target: object, propertyKey: string | symbol) => void {
    return (target, propertyKey) => {
        if (typeof propertyKey !== 'string') return;
        const list = onInputStore.get(target) ?? [];
        list.push({
            methodKey: propertyKey,
            mapId: action.mapId,
            actionName: action.name,
            phase: options.phase ?? 'started',
            consumeBuffer: options.consumeBuffer ?? false,
        });
        onInputStore.set(target, list);
    };
}

/** Registers a zero-closure method slot ID for TaskScheduler binding. */
export function scheduledTask(
    taskId: number
): (target: object, propertyKey: string | symbol) => void {
    return (target, propertyKey) => {
        if (typeof propertyKey !== 'string') return;
        const list = scheduledTaskStore.get(target) ?? [];
        list.push({ methodKey: propertyKey, taskId });
        scheduledTaskStore.set(target, list);
    };
}

export function getUseInputMaps(componentType: ComponentType): readonly UseInputMapMetadata[] {
    return useInputMapStore.get(componentType) ?? [];
}

export function getInputActionBindings(componentType: ComponentType): readonly InputActionBindingMetadata[] {
    return onInputStore.get(componentType.prototype) ?? [];
}

export function getInputFieldBindings(componentType: ComponentType): readonly InputFieldBindingMetadata[] {
    return inputFieldStore.get(componentType.prototype) ?? [];
}

export function getScheduledTaskBindings(componentType: ComponentType): readonly ScheduledTaskMetadata[] {
    return scheduledTaskStore.get(componentType.prototype) ?? [];
}
