import type { GameLoopSystem, FixedUpdateContext, BeforeUpdateContext } from '@axrone/game-loop';
import type { World, Entity } from '@axrone/ecs-runtime';
import type { SceneLoopState } from '../types';
import {
    PhysicsWorld3D,
    Rigidbody3D,
    Collider3D,
    Joint3D,
    CharacterController,
} from '@axrone/physics-3d';
import type {
    IContactListener3D,
    ICollisionEvent3D,
    ISensorEvent3D,
    BodyId3D,
    ShapeId3D,
    IPhysicsWorld3DConfig,
} from '@axrone/physics-core';
import { makeCollisionPairKey } from '@axrone/physics-core';

type AnyWorld = World<any>;
type AnyEntity = Entity<AnyWorld>;

/**
 * High-level, pooled collision context normalized to the receiving entity's perspective.
 * Zero heap allocations per contact — clone manually if retaining beyond the callback.
 */
export interface CollisionContext3D {
    selfEntity: AnyEntity;
    otherEntity: AnyEntity;
    selfCollider: Collider3D | null;
    otherCollider: Collider3D | null;
    selfRigidbody: Rigidbody3D | null;
    otherRigidbody: Rigidbody3D | null;
    relativeVelocity: { x: number; y: number; z: number };
    normal: { x: number; y: number; z: number };
    contactPoint: { x: number; y: number; z: number };
    impulse: number;
    event: ICollisionEvent3D;
}

/**
 * High-level, pooled trigger/sensor context that fires even when either entity
 * has no Rigidbody3D attached. Zero heap allocations per event.
 */
export interface TriggerContext3D {
    selfEntity: AnyEntity;
    otherEntity: AnyEntity;
    selfCollider: Collider3D | null;
    otherCollider: Collider3D | null;
    selfRigidbody: Rigidbody3D | null;
    otherRigidbody: Rigidbody3D | null;
    event: ISensorEvent3D;
}

/**
 * Control object passed to `onPreSolve` handlers allowing scripts to suppress
 * contact resolution dynamically (e.g. one-way platforms, dash phase-through).
 */
export interface ContactSolveControl3D {
    readonly isIgnored: boolean;
    ignore(): void;
}

/**
 * Interface for user script components that want to receive physics collision events.
 * Implement these methods on any Component subclass to receive callbacks.
 * Generic over rigidbody/event types so both 2D and 3D bridges can use the same contract.
 * Defaults preserve the original 3D signature for backward compatibility.
 */
export interface IPhysicsCollisionHandler<
    TRigidbody = Rigidbody3D,
    TCollisionEvent = ICollisionEvent3D,
    TSensorEvent = ISensorEvent3D,
> {
    onCollisionEnter?(other: TRigidbody, event: TCollisionEvent): void;
    onCollisionStay?(other: TRigidbody, event: TCollisionEvent): void;
    onCollisionExit?(other: TRigidbody, event: TCollisionEvent): void;
    onCollisionContextEnter?(context: CollisionContext3D): void;
    onCollisionContextStay?(context: CollisionContext3D): void;
    onCollisionContextExit?(context: CollisionContext3D): void;
    onSensorEnter?(other: TRigidbody, event: TSensorEvent): void;
    onSensorStay?(other: TRigidbody, event: TSensorEvent): void;
    onSensorExit?(other: TRigidbody, event: TSensorEvent): void;
    /** Alias matching Collider.isTrigger naming convention. */
    onTriggerEnter?(other: TRigidbody, event: TSensorEvent): void;
    /** Alias matching Collider.isTrigger naming convention. */
    onTriggerStay?(other: TRigidbody, event: TSensorEvent): void;
    /** Alias matching Collider.isTrigger naming convention. */
    onTriggerExit?(other: TRigidbody, event: TSensorEvent): void;
    onTriggerContextEnter?(context: TriggerContext3D): void;
    onTriggerContextStay?(context: TriggerContext3D): void;
    onTriggerContextExit?(context: TriggerContext3D): void;
    onPreSolve?(context: CollisionContext3D, solve: ContactSolveControl3D): void;
}

interface ContactPair {
    readonly bodyIdA: BodyId3D;
    readonly bodyIdB: BodyId3D;
}

function makePairKey(a: BodyId3D, b: BodyId3D): number {
    return makeCollisionPairKey(Number(a), Number(b));
}

const MILLISECONDS_PER_SECOND = 1000;

export interface PhysicsBridge3DOptions {
    readonly worldConfig?: IPhysicsWorld3DConfig;
    readonly velocityIterations?: number;
    readonly positionIterations?: number;
}

export class PhysicsBridge3D implements GameLoopSystem<SceneLoopState>, IContactListener3D {
    readonly id = 'scene.physics-bridge-3d';

    private readonly _ecsWorld: World<any>;
    private readonly _physicsWorld: PhysicsWorld3D;
    private readonly _velocityIterations: number;
    private readonly _positionIterations: number;

    private readonly _initializedBodies = new WeakSet<Rigidbody3D>();
    private readonly _initializedColliders = new WeakSet<Collider3D>();
    private readonly _initializedJoints = new WeakSet<Joint3D>();
    private readonly _initializedCharacterControllers = new WeakSet<CharacterController>();
    private readonly _bodyIdToComponent = new Map<BodyId3D, Rigidbody3D>();
    private readonly _bodyIdToEntity = new Map<BodyId3D, AnyEntity>();
    private readonly _shapeIdToCollider = new Map<ShapeId3D, Collider3D>();
    private readonly _shapeIdToEntity = new Map<ShapeId3D, AnyEntity>();
    private readonly _componentToEntity = new Map<Rigidbody3D, AnyEntity>();
    private readonly _activeContactPairs = new Set<number>();
    private readonly _activeTriggerPairs = new Set<number>();
    private readonly _pooledContext: CollisionContext3D = {
        selfEntity: null as unknown as AnyEntity,
        otherEntity: null as unknown as AnyEntity,
        selfCollider: null,
        otherCollider: null,
        selfRigidbody: null,
        otherRigidbody: null,
        relativeVelocity: { x: 0, y: 0, z: 0 },
        normal: { x: 0, y: 0, z: 0 },
        contactPoint: { x: 0, y: 0, z: 0 },
        impulse: 0,
        event: null as unknown as ICollisionEvent3D,
    };
    private readonly _pooledTriggerContext: TriggerContext3D = {
        selfEntity: null as unknown as AnyEntity,
        otherEntity: null as unknown as AnyEntity,
        selfCollider: null,
        otherCollider: null,
        selfRigidbody: null,
        otherRigidbody: null,
        event: null as unknown as ISensorEvent3D,
    };

    private _disposed = false;

    constructor(ecsWorld: World<any>, options: PhysicsBridge3DOptions = {}) {
        this._ecsWorld = ecsWorld;
        this._physicsWorld = new PhysicsWorld3D(options.worldConfig);
        this._velocityIterations = options.velocityIterations ?? 10;
        this._positionIterations = options.positionIterations ?? 4;
        this._physicsWorld.setContactListener(this);
    }

    get physicsWorld(): PhysicsWorld3D {
        return this._physicsWorld;
    }

    get isDisposed(): boolean {
        return this._disposed;
    }

    beforeUpdate(_context: BeforeUpdateContext<SceneLoopState>): void {
        if (this._disposed) return;
        this._initializeNewComponents();
    }

    fixedUpdate(context: FixedUpdateContext<SceneLoopState>): void {
        if (this._disposed) return;

        this._physicsWorld.step(
            context.fixedDelta / MILLISECONDS_PER_SECOND,
            this._velocityIterations,
            this._positionIterations
        );

        this._syncAllTransforms();
    }

    onCollisionBegin(event: ICollisionEvent3D): void {
        const bodyIdA = event.bodyIdA as BodyId3D;
        const bodyIdB = event.bodyIdB as BodyId3D;
        const key = makePairKey(bodyIdA, bodyIdB);
        this._activeContactPairs.add(key);

        const entityA = this._resolveEntity(bodyIdA, event.shapeIdA as ShapeId3D);
        const entityB = this._resolveEntity(bodyIdB, event.shapeIdB as ShapeId3D);
        if (entityA && entityB) {
            this._dispatchCollisionBetweenEntities(entityA, entityB, event, 'onCollisionEnter', 'onCollisionContextEnter');
        }
    }

    onCollisionStay(event: ICollisionEvent3D): void {
        const bodyIdA = event.bodyIdA as BodyId3D;
        const bodyIdB = event.bodyIdB as BodyId3D;

        const entityA = this._resolveEntity(bodyIdA, event.shapeIdA as ShapeId3D);
        const entityB = this._resolveEntity(bodyIdB, event.shapeIdB as ShapeId3D);
        if (entityA && entityB) {
            this._dispatchCollisionBetweenEntities(entityA, entityB, event, 'onCollisionStay', 'onCollisionContextStay');
        }
    }

    onCollisionEnd(event: ICollisionEvent3D): void {
        const bodyIdA = event.bodyIdA as BodyId3D;
        const bodyIdB = event.bodyIdB as BodyId3D;
        const key = makePairKey(bodyIdA, bodyIdB);
        this._activeContactPairs.delete(key);

        const entityA = this._resolveEntity(bodyIdA, event.shapeIdA as ShapeId3D);
        const entityB = this._resolveEntity(bodyIdB, event.shapeIdB as ShapeId3D);
        if (entityA && entityB) {
            this._dispatchCollisionBetweenEntities(entityA, entityB, event, 'onCollisionExit', 'onCollisionContextExit');
        }
    }

    private _preSolveIgnored = false;
    private readonly _ignoredContactPairs = new Set<number>();

    /** Returns true if a contact pair was suppressed by an `onPreSolve` handler. */
    isContactIgnored(bodyIdA: BodyId3D, bodyIdB: BodyId3D): boolean {
        return this._ignoredContactPairs.has(makePairKey(bodyIdA, bodyIdB));
    }

    onPreSolve(event: ICollisionEvent3D): void {
        const bodyIdA = event.bodyIdA as BodyId3D;
        const bodyIdB = event.bodyIdB as BodyId3D;
        const entityA = this._resolveEntity(bodyIdA, event.shapeIdA as ShapeId3D);
        const entityB = this._resolveEntity(bodyIdB, event.shapeIdB as ShapeId3D);
        if (!entityA || !entityB) return;

        const key = makePairKey(bodyIdA, bodyIdB);
        const rbA = this._bodyIdToComponent.get(bodyIdA) ?? null;
        const rbB = this._bodyIdToComponent.get(bodyIdB) ?? null;
        const colA = this._shapeIdToCollider.get(event.shapeIdA as ShapeId3D) ?? null;
        const colB = this._shapeIdToCollider.get(event.shapeIdB as ShapeId3D) ?? null;

        this._preSolveIgnored = false;
        this._dispatchPreSolve(entityA, entityB, rbA, rbB, colA, colB, event);
        this._dispatchPreSolve(entityB, entityA, rbB, rbA, colB, colA, event);

        if (this._preSolveIgnored) {
            this._ignoredContactPairs.add(key);
        } else {
            this._ignoredContactPairs.delete(key);
        }
    }

    private _dispatchPreSolve(
        selfEntity: AnyEntity,
        otherEntity: AnyEntity,
        selfRb: Rigidbody3D | null,
        otherRb: Rigidbody3D | null,
        selfCollider: Collider3D | null,
        otherCollider: Collider3D | null,
        event: ICollisionEvent3D
    ): void {
        const ctx = this._pooledContext;
        ctx.selfEntity = selfEntity;
        ctx.otherEntity = otherEntity;
        ctx.selfCollider = selfCollider;
        ctx.otherCollider = otherCollider;
        ctx.selfRigidbody = selfRb;
        ctx.otherRigidbody = otherRb;
        ctx.event = event;

        const bridge = this;
        const solve: ContactSolveControl3D = {
            get isIgnored() {
                return bridge._preSolveIgnored;
            },
            ignore: () => {
                bridge._preSolveIgnored = true;
            },
        };

        const components = selfEntity.getAllComponents();
        for (let i = 0; i < components.length; i++) {
            const component = components[i];
            const handler = component as unknown as IPhysicsCollisionHandler;
            if (typeof handler.onPreSolve === 'function') {
                handler.onPreSolve.call(component, ctx, solve);
            }
        }
    }

    onSensorEnter(event: ISensorEvent3D): void {
        const bodyIdA = event.sensorBodyId as BodyId3D;
        const bodyIdB = event.visitorBodyId as BodyId3D;
        const key = makePairKey(bodyIdA, bodyIdB);
        this._activeTriggerPairs.add(key);

        const entityA = this._resolveEntity(bodyIdA, event.sensorShapeId as ShapeId3D);
        const entityB = this._resolveEntity(bodyIdB, event.visitorShapeId as ShapeId3D);
        if (entityA && entityB) {
            this._dispatchSensorBetweenEntities(entityA, entityB, event, 'onSensorEnter');
        }
    }

    onSensorStay(event: ISensorEvent3D): void {
        const bodyIdA = event.sensorBodyId as BodyId3D;
        const bodyIdB = event.visitorBodyId as BodyId3D;

        const entityA = this._resolveEntity(bodyIdA, event.sensorShapeId as ShapeId3D);
        const entityB = this._resolveEntity(bodyIdB, event.visitorShapeId as ShapeId3D);
        if (entityA && entityB) {
            this._dispatchSensorBetweenEntities(entityA, entityB, event, 'onSensorStay');
        }
    }

    onSensorExit(event: ISensorEvent3D): void {
        const bodyIdA = event.sensorBodyId as BodyId3D;
        const bodyIdB = event.visitorBodyId as BodyId3D;
        const key = makePairKey(bodyIdA, bodyIdB);
        this._activeTriggerPairs.delete(key);

        const entityA = this._resolveEntity(bodyIdA, event.sensorShapeId as ShapeId3D);
        const entityB = this._resolveEntity(bodyIdB, event.visitorShapeId as ShapeId3D);
        if (entityA && entityB) {
            this._dispatchSensorBetweenEntities(entityA, entityB, event, 'onSensorExit');
        }
    }

    dispose(): void {
        if (this._disposed) return;
        this._disposed = true;
        this._physicsWorld.setContactListener(null);
        this._bodyIdToComponent.clear();
        this._bodyIdToEntity.clear();
        this._shapeIdToCollider.clear();
        this._shapeIdToEntity.clear();
        this._componentToEntity.clear();
        this._activeContactPairs.clear();
        this._activeTriggerPairs.clear();
        this._ignoredContactPairs.clear();
        this._physicsWorld[Symbol.dispose]();
    }

    private _initializeNewComponents(): void {
        const entities = this._ecsWorld.getAllEntities();

        for (const entity of entities) {
            if (!entity.active || entity.isDestroyed) continue;

            const rigidbody = entity.getComponent(Rigidbody3D);
            if (rigidbody && !this._initializedBodies.has(rigidbody)) {
                rigidbody.initialize(this._physicsWorld);
                this._initializedBodies.add(rigidbody);
                this._bodyIdToComponent.set(rigidbody.bodyId, rigidbody);
                this._bodyIdToEntity.set(rigidbody.bodyId, entity as unknown as AnyEntity);
                this._componentToEntity.set(rigidbody, entity as unknown as AnyEntity);
            }

            const colliders = this._getCollidersFromEntity(entity);
            for (const collider of colliders) {
                if (this._initializedColliders.has(collider)) continue;
                collider.initialize(this._physicsWorld, rigidbody ?? undefined);
                this._initializedColliders.add(collider);
                if (collider.shapeId !== -1) {
                    this._shapeIdToCollider.set(collider.shapeId, collider);
                    this._shapeIdToEntity.set(collider.shapeId, entity as unknown as AnyEntity);
                }
            }

            const joints = this._getJointsFromEntity(entity);
            for (const joint of joints) {
                if (this._initializedJoints.has(joint)) continue;
                if (!rigidbody) continue;

                const connectedBody = this._resolveConnectedBody(joint);
                joint.initialize(this._physicsWorld, rigidbody, connectedBody ?? undefined);
                this._initializedJoints.add(joint);
            }

            const characterController = entity.getComponent(CharacterController);
            if (characterController && !this._initializedCharacterControllers.has(characterController)) {
                characterController.initialize(this._physicsWorld);
                this._initializedCharacterControllers.add(characterController);
            }
        }
    }

    private _getCollidersFromEntity(entity: ReturnType<AnyWorld['getAllEntities']>[number]): Collider3D[] {
        const result: Collider3D[] = [];
        for (const component of entity.getAllComponents()) {
            if (component instanceof Collider3D) {
                result.push(component);
            }
        }
        return result;
    }

    private _getJointsFromEntity(entity: ReturnType<AnyWorld['getAllEntities']>[number]): Joint3D[] {
        const result: Joint3D[] = [];
        for (const component of entity.getAllComponents()) {
            if (component instanceof Joint3D) {
                result.push(component);
            }
        }
        return result;
    }

    private _resolveConnectedBody(joint: Joint3D): Rigidbody3D | null {
        const connectedBody = joint.connectedBody;
        if (connectedBody && this._initializedBodies.has(connectedBody)) {
            return connectedBody;
        }
        return null;
    }

    private _syncAllTransforms(): void {
        // Iterate tracked bodies instead of scanning every entity: every
        // initialized rigidbody is registered in _componentToEntity, so this
        // is O(bodies) rather than O(entities x components) per fixed step.
        // Entries whose entity died are pruned — the strong maps would
        // otherwise retain destroyed bodies until bridge disposal.
        for (const [rigidbody, entity] of this._componentToEntity) {
            if (entity.isDestroyed) {
                this._componentToEntity.delete(rigidbody);
                this._bodyIdToComponent.delete(rigidbody.bodyId);
                continue;
            }
            if (!entity.active) continue;
            if (this._initializedBodies.has(rigidbody)) {
                rigidbody.syncTransformFromWorld();
            }
        }
    }

    private _resolveEntity(bodyId: BodyId3D, shapeId: ShapeId3D): AnyEntity | undefined {
        return this._bodyIdToEntity.get(bodyId) ?? this._shapeIdToEntity.get(shapeId);
    }

    private _dispatchCollisionBetweenEntities(
        entityA: AnyEntity,
        entityB: AnyEntity,
        event: ICollisionEvent3D,
        method: 'onCollisionEnter' | 'onCollisionStay' | 'onCollisionExit',
        contextMethod: 'onCollisionContextEnter' | 'onCollisionContextStay' | 'onCollisionContextExit'
    ): void {
        const rbA = this._bodyIdToComponent.get(event.bodyIdA as BodyId3D) ?? null;
        const rbB = this._bodyIdToComponent.get(event.bodyIdB as BodyId3D) ?? null;
        const colA = this._shapeIdToCollider.get(event.shapeIdA as ShapeId3D) ?? null;
        const colB = this._shapeIdToCollider.get(event.shapeIdB as ShapeId3D) ?? null;

        this._notifyEntityDirect(entityA, method, contextMethod, rbA, rbB, colA, colB, entityB, event);
        this._notifyEntityDirect(entityB, method, contextMethod, rbB, rbA, colB, colA, entityA, event);
    }

    private _dispatchSensorBetweenEntities(
        entityA: AnyEntity,
        entityB: AnyEntity,
        event: ISensorEvent3D,
        method: 'onSensorEnter' | 'onSensorStay' | 'onSensorExit'
    ): void {
        const rbA = this._bodyIdToComponent.get(event.sensorBodyId as BodyId3D) ?? null;
        const rbB = this._bodyIdToComponent.get(event.visitorBodyId as BodyId3D) ?? null;
        const colA = this._shapeIdToCollider.get(event.sensorShapeId as ShapeId3D) ?? null;
        const colB = this._shapeIdToCollider.get(event.visitorShapeId as ShapeId3D) ?? null;
        this._notifySensorEntityDirect(entityA, entityB, method, rbA, rbB, colA, colB, event);
        this._notifySensorEntityDirect(entityB, entityA, method, rbB, rbA, colB, colA, event);
    }

    private _notifyEntityDirect(
        selfEntity: AnyEntity,
        method: 'onCollisionEnter' | 'onCollisionStay' | 'onCollisionExit',
        contextMethod: 'onCollisionContextEnter' | 'onCollisionContextStay' | 'onCollisionContextExit',
        selfRb: Rigidbody3D | null,
        otherRb: Rigidbody3D | null,
        selfCollider: Collider3D | null,
        otherCollider: Collider3D | null,
        otherEntity: AnyEntity,
        event: ICollisionEvent3D
    ): void {
        const ctx = this._pooledContext;
        ctx.selfEntity = selfEntity;
        ctx.otherEntity = otherEntity;
        ctx.selfCollider = selfCollider;
        ctx.otherCollider = otherCollider;
        ctx.selfRigidbody = selfRb;
        ctx.otherRigidbody = otherRb;
        ctx.event = event;

        const velA = selfRb?.velocity;
        const velB = otherRb?.velocity;
        ctx.relativeVelocity.x = (velB?.x ?? 0) - (velA?.x ?? 0);
        ctx.relativeVelocity.y = (velB?.y ?? 0) - (velA?.y ?? 0);
        ctx.relativeVelocity.z = (velB?.z ?? 0) - (velA?.z ?? 0);

        const isBodyA = selfRb !== null && event.bodyIdA === selfRb.bodyId;
        const manifold = event.manifold;
        const points = manifold?.points;
        let totalImpulse = 0;
        if (points && points.length > 0) {
            for (let i = 0; i < points.length; i++) {
                totalImpulse += Math.abs(points[i].normalImpulse ?? 0);
            }
            const firstPt = isBodyA ? points[0].localPointA : points[0].localPointB;
            ctx.contactPoint.x = firstPt?.x ?? 0;
            ctx.contactPoint.y = firstPt?.y ?? 0;
            ctx.contactPoint.z = firstPt?.z ?? 0;
        } else {
            ctx.contactPoint.x = 0;
            ctx.contactPoint.y = 0;
            ctx.contactPoint.z = 0;
        }
        const mNormal = manifold?.normal;
        const nSign = isBodyA ? 1 : -1;
        ctx.normal.x = (mNormal?.x ?? 0) * nSign;
        ctx.normal.y = (mNormal?.y ?? 0) * nSign;
        ctx.normal.z = (mNormal?.z ?? 0) * nSign;
        ctx.impulse = totalImpulse;

        const components = selfEntity.getAllComponents();
        for (let i = 0; i < components.length; i++) {
            const component = components[i];
            const handler = component as unknown as IPhysicsCollisionHandler;
            const legacyFn = handler[method];
            if (typeof legacyFn === 'function' && otherRb) {
                legacyFn.call(component, otherRb, event);
            }
            const contextFn = handler[contextMethod];
            if (typeof contextFn === 'function') {
                contextFn.call(component, ctx);
            }
        }
    }

    private _notifySensorEntityDirect(
        selfEntity: AnyEntity,
        otherEntity: AnyEntity,
        method: 'onSensorEnter' | 'onSensorStay' | 'onSensorExit',
        selfRb: Rigidbody3D | null,
        otherRb: Rigidbody3D | null,
        selfCollider: Collider3D | null,
        otherCollider: Collider3D | null,
        event: ISensorEvent3D
    ): void {
        const triggerAlias =
            method === 'onSensorEnter'
                ? 'onTriggerEnter'
                : method === 'onSensorStay'
                  ? 'onTriggerStay'
                  : 'onTriggerExit';
        const contextMethod =
            method === 'onSensorEnter'
                ? 'onTriggerContextEnter'
                : method === 'onSensorStay'
                  ? 'onTriggerContextStay'
                  : 'onTriggerContextExit';

        const ctx = this._pooledTriggerContext;
        ctx.selfEntity = selfEntity;
        ctx.otherEntity = otherEntity;
        ctx.selfCollider = selfCollider;
        ctx.otherCollider = otherCollider;
        ctx.selfRigidbody = selfRb;
        ctx.otherRigidbody = otherRb;
        ctx.event = event;

        const components = selfEntity.getAllComponents();
        for (let i = 0; i < components.length; i++) {
            const component = components[i];
            const handler = component as unknown as IPhysicsCollisionHandler;
            const fn = handler[method];
            if (typeof fn === 'function' && otherRb) {
                fn.call(component, otherRb, event);
            }
            const aliasFn = handler[triggerAlias];
            if (typeof aliasFn === 'function' && otherRb) {
                aliasFn.call(component, otherRb, event);
            }
            const ctxFn = handler[contextMethod];
            if (typeof ctxFn === 'function') {
                ctxFn.call(component, ctx);
            }
        }
    }
}

export function createPhysicsBridge3DSystems(
    ecsWorld: AnyWorld,
    options?: PhysicsBridge3DOptions
): { bridge: PhysicsBridge3D; system: GameLoopSystem<SceneLoopState> } {
    const bridge = new PhysicsBridge3D(ecsWorld, options);
    return {
        bridge,
        system: {
            id: bridge.id,
            beforeUpdate: (ctx) => bridge.beforeUpdate(ctx),
            fixedUpdate: (ctx) => bridge.fixedUpdate(ctx),
            dispose: () => bridge.dispose(),
        },
    };
}
