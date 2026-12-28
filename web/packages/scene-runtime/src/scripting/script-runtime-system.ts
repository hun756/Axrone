import type { GameLoopSystem, BeforeUpdateContext, FixedUpdateContext } from '@axrone/game-loop';
import type { Entity, World } from '@axrone/ecs-runtime';
import type { SceneLoopState } from '../types';
import { ScriptRuntimeBinder, type BindableInputDriverLike } from './script-runtime-binder';

/**
 * GameLoopSystem adapter that automatically binds/unbinds entities' components
 * into a `ScriptRuntimeBinder` and steps input + timing-wheel tasks each frame.
 */
export class ScriptRuntimeSystem implements GameLoopSystem<SceneLoopState> {
    readonly id = 'scene.script-runtime';
    public readonly binder: ScriptRuntimeBinder;
    private readonly _world: World<any>;
    private readonly _boundEntities = new WeakSet<Entity<any>>();

    constructor(world: World<any>, binder: ScriptRuntimeBinder = new ScriptRuntimeBinder()) {
        this._world = world;
        this.binder = binder;
    }

    registerDriver(driver: BindableInputDriverLike): void {
        this.binder.registerDriver(driver);
    }

    beforeUpdate(_context: BeforeUpdateContext<SceneLoopState>): void {
        const entities = this._world.getAllEntities();
        for (let i = 0; i < entities.length; i++) {
            const entity = entities[i];
            if (entity.isDestroyed || this._boundEntities.has(entity)) continue;
            this._boundEntities.add(entity);
            const comps = entity.getAllComponents();
            for (let c = 0; c < comps.length; c++) {
                this.binder.bind(comps[c]);
            }
        }
    }

    fixedUpdate(context: FixedUpdateContext<SceneLoopState>): void {
        this.binder.step(context.fixedDelta);
    }

    dispose(): void {
        this.binder.dispose();
    }
}

export type GizmoCommand =
    | { readonly kind: 'line'; readonly color: string; readonly from: { x: number; y: number; z: number }; readonly to: { x: number; y: number; z: number } }
    | { readonly kind: 'wireSphere'; readonly color: string; readonly center: { x: number; y: number; z: number }; readonly radius: number };

/**
 * Lightweight zero-coupling Gizmo recorder that invokes `onDrawGizmos` and
 * `onDrawGizmosSelected` on active components and emits draw commands for Editor/debug overlays.
 */
export class GizmoRecorder {
    private _color = '#00ff88';
    private readonly _commands: GizmoCommand[] = [];

    setColor(color: string): void {
        this._color = color;
    }

    drawLine(from: { x: number; y: number; z: number }, to: { x: number; y: number; z: number }): void {
        this._commands.push({ kind: 'line', color: this._color, from, to });
    }

    drawWireSphere(center: { x: number; y: number; z: number }, radius: number): void {
        this._commands.push({ kind: 'wireSphere', color: this._color, center, radius });
    }

    collect(entities: readonly Entity<any>[], selectedEntity?: Entity<any> | null): readonly GizmoCommand[] {
        this._commands.length = 0;
        for (let i = 0; i < entities.length; i++) {
            const entity = entities[i];
            if (entity.isDestroyed || !entity.active) continue;
            const isSelected = selectedEntity === entity;
            const comps = entity.getAllComponents();
            for (let c = 0; c < comps.length; c++) {
                const comp = comps[c] as {
                    onDrawGizmos?: (gizmos: GizmoRecorder) => void;
                    onDrawGizmosSelected?: (gizmos: GizmoRecorder) => void;
                };
                if (typeof comp.onDrawGizmos === 'function') {
                    comp.onDrawGizmos(this);
                }
                if (isSelected && typeof comp.onDrawGizmosSelected === 'function') {
                    comp.onDrawGizmosSelected(this);
                }
            }
        }
        return this._commands;
    }

    clear(): void {
        this._commands.length = 0;
    }
}
