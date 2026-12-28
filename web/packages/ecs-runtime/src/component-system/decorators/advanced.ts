import type { ComponentType } from '../types/component';
import type { PropertyAssetKind } from './property';

export interface AssetRefOptions<T> {
    readonly id: string;
    readonly kind: PropertyAssetKind;
    readonly loader?: (id: string, signal?: AbortSignal) => Promise<T>;
}

/**
 * Strongly-typed asset reference handle supporting lazy preload and
 * AbortSignal cancellation for async component lifecycles.
 */
export class AssetRef<T = unknown> {
    public readonly id: string;
    public readonly kind: PropertyAssetKind;
    private readonly _loader?: (id: string, signal?: AbortSignal) => Promise<T>;
    private _resolved: T | undefined;
    private _loaded = false;

    constructor(options: AssetRefOptions<T>) {
        this.id = options.id;
        this.kind = options.kind;
        this._loader = options.loader;
    }

    get isLoaded(): boolean {
        return this._loaded;
    }

    get value(): T | undefined {
        return this._resolved;
    }

    setResolved(asset: T): void {
        this._resolved = asset;
        this._loaded = true;
    }

    async preload(options?: { readonly signal?: AbortSignal }): Promise<T> {
        if (this._loaded) return this._resolved as T;
        if (!this._loader) {
            throw new Error(`AssetRef '${this.id}' (${this.kind}) has no loader attached`);
        }
        const signal = options?.signal;
        if (signal?.aborted) {
            throw new Error(`AssetRef preload aborted for '${this.id}'`);
        }
        const asset = await this._loader(this.id, signal);
        if (signal?.aborted) {
            throw new Error(`AssetRef preload aborted for '${this.id}'`);
        }
        this._resolved = asset;
        this._loaded = true;
        return asset;
    }
}

export type ScriptMigrationFn = (raw: Record<string, unknown>) => Record<string, unknown>;
export type ScriptMigrationsMap = Readonly<Record<number, ScriptMigrationFn>>;

export interface ScriptSystemMetadata {
    readonly name: string;
    readonly phase: 'input' | 'physics-pre' | 'gameplay' | 'ai' | 'camera' | 'ui' | 'late';
    readonly query: readonly ComponentType[];
    readonly systemClass: Function;
}

const migrationsStore = new WeakMap<ComponentType, { version: number; migrations: ScriptMigrationsMap }>();
const scriptSystemRegistry: ScriptSystemMetadata[] = [];

/** Declares versioned schema migrations for a Component class. */
export function registerScriptMigrations(
    componentType: ComponentType,
    version: number,
    migrations: ScriptMigrationsMap
): void {
    migrationsStore.set(componentType, { version, migrations });
}

/**
 * Sequentially migrates serialized component data from `fromVersion` up to the
 * target class version without losing renamed or transformed fields.
 */
export function migrateComponentData(
    componentType: ComponentType,
    fromVersion: number,
    raw: Record<string, unknown>
): { readonly version: number; readonly data: Record<string, unknown> } {
    const entry = migrationsStore.get(componentType);
    if (!entry || fromVersion >= entry.version) {
        return { version: entry?.version ?? fromVersion, data: raw };
    }

    let current = { ...raw };
    for (let v = fromVersion; v < entry.version; v++) {
        const fn = entry.migrations[v];
        if (fn) {
            current = fn(current);
        }
    }
    return { version: entry.version, data: current };
}

/** Marks a class as a hybrid batch-executed `@scriptSystem`. */
export function scriptSystem(options: {
    readonly name: string;
    readonly phase: ScriptSystemMetadata['phase'];
    readonly query: readonly ComponentType[];
}): <T extends Function>(target: T) => T {
    return (target) => {
        scriptSystemRegistry.push({
            name: options.name,
            phase: options.phase,
            query: options.query,
            systemClass: target,
        });
        return target;
    };
}

export function getRegisteredScriptSystems(): readonly ScriptSystemMetadata[] {
    return scriptSystemRegistry;
}
