import type { ComponentType } from '../types/component';

/**
 * Fast, deterministic Mulberry32 PRNG suitable for per-entity gameplay randomness,
 * replays, and rollback netcode.
 */
export class SeededRng {
    private _state: number;

    constructor(seed: number = 0x12345678) {
        this._state = seed >>> 0;
    }

    get state(): number {
        return this._state;
    }

    setSeed(seed: number): void {
        this._state = seed >>> 0;
    }

    /** Returns a float in [0, 1). */
    next(): number {
        let t = (this._state = (this._state + 0x6d2b79f5) >>> 0);
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    }

    /** Returns a float in [min, max). */
    range(min: number, max: number): number {
        return min + this.next() * (max - min);
    }

    /** Returns an integer in [min, max] inclusive. */
    int(min: number, max: number): number {
        return Math.floor(min + this.next() * (max - min + 1));
    }

    chance(probability: number): boolean {
        return this.next() < probability;
    }
}

export type ServiceToken<T = unknown> = (new (...args: any[]) => T) | symbol | string;

/**
 * Lightweight O(1) scoped Dependency Injection container for Scene/World services.
 */
export class ServiceContainer {
    private readonly _services = new Map<ServiceToken, unknown>();

    register<T>(token: ServiceToken<T>, instance: T): void {
        this._services.set(token, instance);
    }

    resolve<T>(token: ServiceToken<T>): T | undefined {
        return this._services.get(token) as T | undefined;
    }

    require<T>(token: ServiceToken<T>): T {
        if (!this._services.has(token)) {
            throw new Error(`Service not registered: ${String(token)}`);
        }
        return this._services.get(token) as T;
    }

    unregister(token: ServiceToken): boolean {
        return this._services.delete(token);
    }

    clear(): void {
        this._services.clear();
    }
}

export interface InjectMetadata {
    readonly propertyKey: string;
    readonly token: ServiceToken;
}

const injectStore = new WeakMap<object, InjectMetadata[]>();

/** Marks a component property for automatic injection from a `ServiceContainer`. */
export function inject<T>(token: ServiceToken<T>): (target: object, propertyKey: string | symbol) => void {
    return (target, propertyKey) => {
        if (typeof propertyKey !== 'string') return;
        const list = injectStore.get(target) ?? [];
        list.push({ propertyKey, token });
        injectStore.set(target, list);
    };
}

export function getInjectMetadata(componentType: ComponentType): readonly InjectMetadata[] {
    return injectStore.get(componentType.prototype) ?? [];
}

/** Resolves all `@inject` properties on a component instance once at bind time. */
export function applyInjections(instance: object, container: ServiceContainer): number {
    const meta = getInjectMetadata(instance.constructor as ComponentType);
    const record = instance as Record<string, unknown>;
    let injected = 0;
    for (let i = 0; i < meta.length; i++) {
        const entry = meta[i];
        const service = container.resolve(entry.token);
        if (service !== undefined) {
            record[entry.propertyKey] = service;
            injected += 1;
        }
    }
    return injected;
}

export interface StateMetadata {
    readonly stateName: string;
    readonly methodKey: string;
    readonly phase: 'enter' | 'update' | 'exit';
}

const stateStore = new WeakMap<object, StateMetadata[]>();

/** Decorator registering a method as an FSM state handler (`enter` / `update` / `exit`). */
export function state(
    stateName: string,
    phase: 'enter' | 'update' | 'exit' = 'update'
): (target: object, propertyKey: string | symbol) => void {
    return (target, propertyKey) => {
        if (typeof propertyKey !== 'string') return;
        const list = stateStore.get(target) ?? [];
        list.push({ stateName, methodKey: propertyKey, phase });
        stateStore.set(target, list);
    };
}

export function getStateMetadata(componentType: ComponentType): readonly StateMetadata[] {
    return stateStore.get(componentType.prototype) ?? [];
}

/** Minimal zero-allocation FSM runner driven by `@state` decorator metadata. */
export class StateMachine {
    private readonly _owner: Record<string, unknown>;
    private readonly _states = new Map<
        string,
        { enter?: () => void; update?: (dt: number) => void; exit?: () => void }
    >();
    private _currentState: string | null = null;

    constructor(owner: object, initialState?: string) {
        this._owner = owner as Record<string, unknown>;
        const meta = getStateMetadata(owner.constructor as ComponentType);
        for (let i = 0; i < meta.length; i++) {
            const entry = meta[i];
            const fn = this._owner[entry.methodKey];
            if (typeof fn !== 'function') continue;

            let bucket = this._states.get(entry.stateName);
            if (!bucket) {
                bucket = {};
                this._states.set(entry.stateName, bucket);
            }
            bucket[entry.phase] = fn as never;
        }

        if (initialState !== undefined) {
            this.transitionTo(initialState);
        }
    }

    get currentState(): string | null {
        return this._currentState;
    }

    transitionTo(nextState: string): boolean {
        if (this._currentState === nextState) return false;
        if (this._currentState !== null) {
            this._states.get(this._currentState)?.exit?.call(this._owner);
        }
        this._currentState = nextState;
        this._states.get(nextState)?.enter?.call(this._owner);
        return true;
    }

    update(dt: number): void {
        if (this._currentState === null) return;
        this._states.get(this._currentState)?.update?.call(this._owner, dt);
    }
}
