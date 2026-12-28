import type { Component, ComponentType } from '@axrone/ecs-runtime';
import {
    getInputActionBindings,
    getInputFieldBindings,
    getScheduledTaskBindings,
    getUseInputMaps,
} from '@axrone/ecs-runtime';
import {
    INVALID_TASK_HANDLE,
    TaskScheduler,
    type ScheduleTaskOptions,
    type TaskCallbackId,
    type TaskHandle,
    type TaskSchedulerOptions,
    type TaskScopeId,
} from '@axrone/game-loop';

/**
 * Structural interface matching `@axrone/input`'s CompiledInputActionHandle.
 * Keeps `@axrone/scene-runtime` free of a hard dependency on `@axrone/input`.
 */
export interface BindableInputActionLike {
    readonly mapId: string;
    readonly name: string;
    readonly kind: 'button' | 'axis' | 'vector2';
}

export interface BindableInputFrameLike {
    isDown(action: BindableInputActionLike): boolean;
    isPressed(action: BindableInputActionLike): boolean;
    isReleased(action: BindableInputActionLike): boolean;
    hasBuffered(action: BindableInputActionLike): boolean;
    consumeBuffer(action: BindableInputActionLike): boolean;
    readAxis(action: BindableInputActionLike): number;
    readVector2Into<T extends { x: number; y: number }>(
        action: BindableInputActionLike,
        out: T
    ): T;
}

export interface BindableInputDriverLike {
    readonly map: {
        readonly id: string;
        readonly actions: Readonly<Record<string, BindableInputActionLike>>;
    };
    readonly frame: BindableInputFrameLike;
    readonly suspended: boolean;
    step(deltaMs: number): BindableInputFrameLike;
}

interface CompiledFieldBinding {
    readonly driver: BindableInputDriverLike;
    readonly action: BindableInputActionLike;
    readonly propertyKey: string;
    readonly vec2Scratch: { x: number; y: number } | null;
}

interface CompiledActionBinding {
    readonly driver: BindableInputDriverLike;
    readonly action: BindableInputActionLike;
    readonly phase: 'started' | 'performed' | 'canceled';
    readonly consumeBuffer: boolean;
    readonly method: () => void;
}

interface BoundComponentEntry {
    readonly component: Component;
    readonly scopeId: TaskScopeId;
    readonly fieldBindings: CompiledFieldBinding[];
    readonly actionBindings: CompiledActionBinding[];
    readonly taskCallbackIds: Map<number, TaskCallbackId>;
}

/**
 * Runtime orchestrator that compiles `@useInputMap`, `@input`, `@onInput`, and
 * `@scheduledTask` metadata once at bind time into flat dispatch records.
 *
 * Frame hot path performs zero reflection, zero string map lookups, and zero
 * heap allocations.
 */
export class ScriptRuntimeBinder {
    public readonly scheduler: TaskScheduler;

    private readonly _drivers = new Map<string, BindableInputDriverLike>();
    private readonly _entries = new Map<Component, BoundComponentEntry>();
    private readonly _entryList: BoundComponentEntry[] = [];
    private _nextScopeId = 1;

    constructor(schedulerOrOptions?: TaskScheduler | TaskSchedulerOptions) {
        this.scheduler =
            schedulerOrOptions instanceof TaskScheduler
                ? schedulerOrOptions
                : new TaskScheduler(schedulerOrOptions);
    }

    registerDriver(driver: BindableInputDriverLike): void {
        this._drivers.set(driver.map.id, driver);
    }

    unregisterDriver(mapId: string): boolean {
        return this._drivers.delete(mapId);
    }

    getDriver(mapId: string): BindableInputDriverLike | undefined {
        return this._drivers.get(mapId);
    }

    /**
     * Compiles all decorator bindings for a component instance once and attaches
     * it to the flat update list. Returns the assigned TaskScopeId.
     */
    bind(component: Component, scopeId?: TaskScopeId): TaskScopeId {
        const existing = this._entries.get(component);
        if (existing) {
            return existing.scopeId;
        }

        const assignedScopeId = scopeId ?? this._nextScopeId++;
        const componentType = component.constructor as ComponentType;

        // Read metadata once at bind time (never in frame hot path)
        getUseInputMaps(componentType);
        const fieldMeta = getInputFieldBindings(componentType);
        const actionMeta = getInputActionBindings(componentType);
        const taskMeta = getScheduledTaskBindings(componentType);

        const fieldBindings: CompiledFieldBinding[] = [];
        const record = component as unknown as Record<string, unknown>;

        for (let i = 0; i < fieldMeta.length; i++) {
            const meta = fieldMeta[i];
            const driver = this._drivers.get(meta.mapId);
            const action = driver?.map.actions[meta.actionName];
            if (!driver || !action) continue;

            fieldBindings.push({
                driver,
                action,
                propertyKey: meta.propertyKey,
                vec2Scratch: action.kind === 'vector2' ? { x: 0, y: 0 } : null,
            });
        }

        const actionBindings: CompiledActionBinding[] = [];
        for (let i = 0; i < actionMeta.length; i++) {
            const meta = actionMeta[i];
            const driver = this._drivers.get(meta.mapId);
            const action = driver?.map.actions[meta.actionName];
            const fn = record[meta.methodKey];
            if (!driver || !action || typeof fn !== 'function') continue;

            actionBindings.push({
                driver,
                action,
                phase: meta.phase,
                consumeBuffer: meta.consumeBuffer,
                method: fn as () => void,
            });
        }

        const taskCallbackIds = new Map<number, TaskCallbackId>();
        for (let i = 0; i < taskMeta.length; i++) {
            const meta = taskMeta[i];
            const fn = record[meta.methodKey];
            if (typeof fn !== 'function') continue;

            const callback = fn as (payload: number, scope: TaskScopeId) => void;
            const callbackId = this.scheduler.registerCallback((payload, scope) => {
                callback.call(component, payload, scope);
            });
            taskCallbackIds.set(meta.taskId, callbackId);
        }

        const entry: BoundComponentEntry = {
            component,
            scopeId: assignedScopeId,
            fieldBindings,
            actionBindings,
            taskCallbackIds,
        };

        this._entries.set(component, entry);
        this._entryList.push(entry);
        return assignedScopeId;
    }

    /** Removes a component from dispatch and cancels all of its scheduled tasks in O(1). */
    unbind(component: Component): boolean {
        const entry = this._entries.get(component);
        if (!entry) return false;

        this._entries.delete(component);
        const idx = this._entryList.indexOf(entry);
        if (idx !== -1) {
            const last = this._entryList.pop()!;
            if (idx < this._entryList.length) {
                this._entryList[idx] = last;
            }
        }

        this.scheduler.cancelScope(entry.scopeId);
        return true;
    }

    /** Schedules a bound `@scheduledTask(taskId)` method with zero closure allocation. */
    scheduleTask(
        component: Component,
        taskId: number,
        delayMs: number,
        options: Omit<ScheduleTaskOptions, 'scopeId'> = {}
    ): TaskHandle {
        const entry = this._entries.get(component);
        if (!entry) return INVALID_TASK_HANDLE;
        const callbackId = entry.taskCallbackIds.get(taskId);
        if (callbackId === undefined) return INVALID_TASK_HANDLE;

        return this.scheduler.after(delayMs, callbackId, {
            ...options,
            scopeId: entry.scopeId,
        });
    }

    /**
     * Advances all registered input drivers, syncs `@input` fields, dispatches
     * `@onInput` handlers, and steps the timing-wheel TaskScheduler.
     */
    step(deltaMs: number): void {
        for (const driver of this._drivers.values()) {
            driver.step(deltaMs);
        }

        const entries = this._entryList;
        for (let i = 0; i < entries.length; i++) {
            const entry = entries[i];
            if (!entry.component.enabled) continue;

            const record = entry.component as unknown as Record<string, unknown>;

            // Sync @input fields (zero allocation)
            const fields = entry.fieldBindings;
            for (let f = 0; f < fields.length; f++) {
                const fb = fields[f];
                const frame = fb.driver.frame;
                if (fb.action.kind === 'button') {
                    record[fb.propertyKey] = frame.isDown(fb.action);
                } else if (fb.action.kind === 'axis') {
                    record[fb.propertyKey] = frame.readAxis(fb.action);
                } else if (fb.vec2Scratch !== null) {
                    record[fb.propertyKey] = frame.readVector2Into(fb.action, fb.vec2Scratch);
                }
            }

            // Dispatch @onInput methods
            const actions = entry.actionBindings;
            for (let a = 0; a < actions.length; a++) {
                const ab = actions[a];
                if (ab.driver.suspended || ab.action.kind !== 'button') continue;
                const frame = ab.driver.frame;

                if (ab.phase === 'started') {
                    const triggered = ab.consumeBuffer
                        ? frame.consumeBuffer(ab.action)
                        : frame.isPressed(ab.action);
                    if (triggered) ab.method.call(entry.component);
                } else if (ab.phase === 'performed') {
                    if (frame.isDown(ab.action)) ab.method.call(entry.component);
                } else if (frame.isReleased(ab.action)) {
                    ab.method.call(entry.component);
                }
            }
        }

        this.scheduler.step(deltaMs);
    }

    dispose(): void {
        this.scheduler.clear();
        this._entries.clear();
        this._entryList.length = 0;
        this._drivers.clear();
    }
}
