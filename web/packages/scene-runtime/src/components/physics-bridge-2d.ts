import type { GameLoopSystem, BeforeUpdateContext } from '@axrone/game-loop';
import type { World, Entity, Component } from '@axrone/ecs-runtime';
import type { SceneLoopState } from '../types';
import {
    PhysicsWorld2D,
    Rigidbody2D,
    Collider2D,
    Joint2D,
    GearJoint2D,
    _setPhysicsWorld2DBridgeProvider,
} from '@axrone/physics-2d';
import { PrefabNodeBinding } from '@axrone/scene-prefab';
import type {
    IContactListener2D,
    ICollisionEvent2D,
    ISensorEvent2D,
    IPhysicsWorldConfig,
} from '@axrone/physics-core';
import type { BodyId, ShapeId } from '@axrone/physics-core';
import { makeCollisionPairKey } from '@axrone/physics-core';
import type { IPhysicsCollisionHandler } from './physics-bridge-3d';
import {
    applyBodyReference,
    applyJointReferences,
    destroyJointConstraint,
    ensureColliderShape,
    ensureJointConstraint,
    ensureRigidbodyBody,
    readPendingBodyReference,
    readPendingJointReferences,
} from '../physics-reference-contract';

type AnyWorld = World<any>;
type AnyEntity = Entity<AnyWorld>;

/**
 * Control object passed to `onPreSolve` handlers allowing scripts to suppress
 * contact resolution dynamically (e.g. one-way platforms, dash phase-through).
 */
export interface ContactSolveControl {
    readonly isIgnored: boolean;
    ignore(): void;
}

/**
 * High-level, pooled 2D collision context normalized to the receiving entity's perspective.
 * Zero heap allocations per contact — clone manually if retaining beyond the callback.
 */
export interface CollisionContext2D {
    selfEntity: AnyEntity;
    otherEntity: AnyEntity;
    selfCollider: Collider2D | null;
    otherCollider: Collider2D | null;
    selfRigidbody: Rigidbody2D | null;
    otherRigidbody: Rigidbody2D | null;
    relativeVelocity: { x: number; y: number };
    normal: { x: number; y: number };
    contactPoint: { x: number; y: number };
    impulse: number;
    event: ICollisionEvent2D;
}

/**
 * High-level, pooled 2D trigger/sensor context that fires even when either entity
 * has no Rigidbody2D attached. Zero heap allocations per event.
 */
export interface TriggerContext2D {
    selfEntity: AnyEntity;
    otherEntity: AnyEntity;
    selfCollider: Collider2D | null;
    otherCollider: Collider2D | null;
    selfRigidbody: Rigidbody2D | null;
    otherRigidbody: Rigidbody2D | null;
    event: ISensorEvent2D;
}

/**
 * Type alias for 2D physics collision handler used by user @script components.
 */
export type IPhysicsCollisionHandler2D = IPhysicsCollisionHandler<
    Rigidbody2D,
    ICollisionEvent2D,
    ISensorEvent2D
> & {
    onCollisionContextEnter?(context: CollisionContext2D): void;
    onCollisionContextStay?(context: CollisionContext2D): void;
    onCollisionContextExit?(context: CollisionContext2D): void;
    onTriggerContextEnter?(context: TriggerContext2D): void;
    onTriggerContextStay?(context: TriggerContext2D): void;
    onTriggerContextExit?(context: TriggerContext2D): void;
    onPreSolve?(context: CollisionContext2D, solve: ContactSolveControl): void;
};

interface ContactPair2D {
    readonly bodyIdA: BodyId;
    readonly bodyIdB: BodyId;
}

function makePairKey2D(a: BodyId, b: BodyId): number {
    return makeCollisionPairKey(Number(a), Number(b));
}

const MILLISECONDS_PER_SECOND = 1000;

class LoopMillisecondsPhysicsWorld2D extends PhysicsWorld2D {
    override step(
        deltaTimeMs: number,
        velocityIterations?: number,
        positionIterations?: number
    ): void {
        super.step(
            deltaTimeMs / MILLISECONDS_PER_SECOND,
            velocityIterations,
            positionIterations
        );
    }
}

export interface PhysicsBridge2DOptions {
    readonly worldConfig?: IPhysicsWorldConfig;
    readonly velocityIterations?: number;
    readonly positionIterations?: number;
}

interface DestroyStateProbe {
    readonly state?: unknown;
}

// Both provider slots are process-global, so the bridges that own them are
// tracked in creation order. Disposing an older bridge must not blank the
// providers that a newer, still-live bridge installed.
const bridge2DOwnerStack: PhysicsBridge2D[] = [];

function installBridgeWorld2DProviders(owner: PhysicsBridge2D | null): void {
    if (!owner) {
        _setPhysicsWorld2DBridgeProvider(null);
        Rigidbody2D._setBridgeWorldProvider(null);
        return;
    }

    const provider = () => (owner.isDisposed ? null : owner.physicsWorld);
    _setPhysicsWorld2DBridgeProvider(provider);
    Rigidbody2D._setBridgeWorldProvider(provider);
}

/**
 * Bridge between the 2D physics engine and the scene-runtime game loop.
 *
 * Unlike the 3D bridge, this bridge does NOT create bodies/shapes or sync
 * transforms — Rigidbody2D/Collider2D are self-managing (they create their
 * own bodies in start() and sync in fixedUpdate()). The bridge's role is:
 *   1. Own the PhysicsWorld2D instance and expose it to components
 *   2. Set the contact listener so collision/sensor events reach user scripts
 *   3. Track body→component→entity mappings for event dispatch
 *   4. Track active contact/trigger pairs for begin/stay/exit semantics
 *   5. Close the ordering gaps the self-managing lifecycle cannot cover alone:
 *      deferred body/shape creation, and the entity-id joint references the
 *      Editor authors, which stay strings until the entities they name exist.
 */
export class PhysicsBridge2D implements GameLoopSystem<SceneLoopState>, IContactListener2D {
    readonly id = 'scene.physics-bridge-2d';

    private readonly _ecsWorld: World<any>;
    private readonly _physicsWorld: PhysicsWorld2D;
    private readonly _velocityIterations: number;
    private readonly _positionIterations: number;

    private readonly _registeredBodies = new WeakSet<Rigidbody2D>();
    private readonly _registeredColliders = new WeakSet<Collider2D>();
    private readonly _resolvedJoints = new WeakSet<Joint2D>();
    private readonly _bodyIdToComponent = new Map<BodyId, Rigidbody2D>();
    private readonly _bodyIdToEntity = new Map<BodyId, AnyEntity>();
    private readonly _shapeIdToCollider = new Map<ShapeId, Collider2D>();
    private readonly _shapeIdToEntity = new Map<ShapeId, AnyEntity>();
    private readonly _componentToEntity = new Map<Rigidbody2D, AnyEntity>();
    private readonly _activeContactPairs = new Set<number>();
    private readonly _activeTriggerPairs = new Set<number>();
    private readonly _pooledContext: CollisionContext2D = {
        selfEntity: null as unknown as AnyEntity,
        otherEntity: null as unknown as AnyEntity,
        selfCollider: null,
        otherCollider: null,
        selfRigidbody: null,
        otherRigidbody: null,
        relativeVelocity: { x: 0, y: 0 },
        normal: { x: 0, y: 0 },
        contactPoint: { x: 0, y: 0 },
        impulse: 0,
        event: null as unknown as ICollisionEvent2D,
    };
    private readonly _pooledTriggerContext: TriggerContext2D = {
        selfEntity: null as unknown as AnyEntity,
        otherEntity: null as unknown as AnyEntity,
        selfCollider: null,
        otherCollider: null,
        selfRigidbody: null,
        otherRigidbody: null,
        event: null as unknown as ISensorEvent2D,
    };
    private _preSolveIgnored = false;
    private readonly _solveControl: ContactSolveControl = {
        get isIgnored() {
            return false;
        },
        ignore: () => {
            this._preSolveIgnored = true;
        },
    };

    private readonly _jointOwners = new Map<Joint2D, AnyEntity>();
    private readonly _pendingJoints = new Set<Joint2D>();
    private readonly _entityRefIndex = new Map<string, AnyEntity>();
    private readonly _componentRefIndex = new Map<string, Component>();
    private readonly _componentOwnerIndex = new Map<string, AnyEntity>();

    private _structureVersion = 0;
    private _resolvedStructureVersion = -1;
    private _lastEntityCount = -1;

    private _disposed = false;

    constructor(ecsWorld: World<any>, options: PhysicsBridge2DOptions = {}) {
        this._ecsWorld = ecsWorld;

        const gravity = options.worldConfig?.gravity;
        const config: IPhysicsWorldConfig = {
            ...options.worldConfig,
            gravity: gravity
                ? { x: Number((gravity as any).x ?? 0), y: Number((gravity as any).y ?? -9.81) }
                : { x: 0, y: -9.81 },
        };

        this._physicsWorld = new LoopMillisecondsPhysicsWorld2D(config);
        this._velocityIterations = options.velocityIterations ?? 8;
        this._positionIterations = options.positionIterations ?? 3;
        this._physicsWorld.setContactListener(this);

        // Register this bridge as the world provider so PhysicsWorld2DComponent
        // reuses our world instead of creating a second instance, and so
        // colliders and joints resolve the same world without that component.
        bridge2DOwnerStack.push(this);
        installBridgeWorld2DProviders(this);
    }

    get physicsWorld(): PhysicsWorld2D {
        return this._physicsWorld;
    }

    get isDisposed(): boolean {
        return this._disposed;
    }

    /**
     * Joints still waiting on a prerequisite (a body id, a connected body
     * reference, or the constraints a gear joint couples). Non-zero for a frame
     * or two after a scene load is normal; a value that never drains means an
     * authored reference names something the scene does not have.
     */
    get pendingJointCount(): number {
        return this._pendingJoints.size;
    }

    beforeUpdate(_context: BeforeUpdateContext<SceneLoopState>): void {
        if (this._disposed) return;
        this._registerNewComponents();
    }

    /**
     * Public registration trigger. Call this after creating bodies/shapes externally
     * (e.g. in tests or non-ECS harnesses) to ensure the bridge discovers them
     * before the next physics step.
     */
    registerNewComponents(): void {
        if (this._disposed) return;
        this._registerNewComponents();
    }

    fixedUpdate(_context: { fixedDelta: number }): void {
        if (this._disposed) return;
        // In self-manage pattern, Rigidbody2D.fixedUpdate() handles step() and sync.
        // The bridge does NOT step the world — PhysicsWorld2DComponent.fixedUpdate()
        // does, which physics-bridge-2d-dt-contract.test.ts pins at this seam.
        // Retrying deferred joint work here is step-neutral: a joint whose
        // prerequisites only appeared during this frame gets its constraint
        // before the next step instead of one step late. The empty-pending test
        // keeps the steady-state cost at a single size read.
        this._resolvePendingJoints();
    }

    // ── IContactListener2D ────────────────────────────────────────────────
    // The 2D contact manager now dispatches sensor events natively
    // (onSensorEnter/Stay/Exit) — same as the 3D engine. The bridge
    // simply routes them to user @script handlers.

    onCollisionBegin(event: ICollisionEvent2D): void {
        const bodyIdA = event.bodyIdA;
        const bodyIdB = event.bodyIdB;
        const key = makePairKey2D(bodyIdA, bodyIdB);

        const entityA = this._resolveEntity(bodyIdA, event.shapeIdA);
        const entityB = this._resolveEntity(bodyIdB, event.shapeIdB);
        if (!entityA || !entityB) return;

        this._activeContactPairs.add(key);
        this._dispatchCollisionBetweenEntities(entityA, entityB, event, 'onCollisionEnter', 'onCollisionContextEnter');
    }

    onCollisionStay(event: ICollisionEvent2D): void {
        const bodyIdA = event.bodyIdA;
        const bodyIdB = event.bodyIdB;

        const entityA = this._resolveEntity(bodyIdA, event.shapeIdA);
        const entityB = this._resolveEntity(bodyIdB, event.shapeIdB);
        if (!entityA || !entityB) return;

        this._dispatchCollisionBetweenEntities(entityA, entityB, event, 'onCollisionStay', 'onCollisionContextStay');
    }

    onCollisionEnd(event: ICollisionEvent2D): void {
        const bodyIdA = event.bodyIdA;
        const bodyIdB = event.bodyIdB;
        const key = makePairKey2D(bodyIdA, bodyIdB);

        const entityA = this._resolveEntity(bodyIdA, event.shapeIdA);
        const entityB = this._resolveEntity(bodyIdB, event.shapeIdB);
        if (!entityA || !entityB) return;

        this._activeContactPairs.delete(key);
        this._dispatchCollisionBetweenEntities(entityA, entityB, event, 'onCollisionExit', 'onCollisionContextExit');
    }

    onSensorEnter(event: ISensorEvent2D): void {
        const bodyIdA = event.sensorBodyId;
        const bodyIdB = event.visitorBodyId;
        const key = makePairKey2D(bodyIdA, bodyIdB);
        this._activeTriggerPairs.add(key);

        const entityA = this._resolveEntity(bodyIdA, event.sensorShapeId);
        const entityB = this._resolveEntity(bodyIdB, event.visitorShapeId);
        if (entityA && entityB) {
            this._dispatchSensorBetweenEntities(entityA, entityB, event, 'onSensorEnter');
        }
    }

    onSensorStay(event: ISensorEvent2D): void {
        const bodyIdA = event.sensorBodyId;
        const bodyIdB = event.visitorBodyId;

        const entityA = this._resolveEntity(bodyIdA, event.sensorShapeId);
        const entityB = this._resolveEntity(bodyIdB, event.visitorShapeId);
        if (entityA && entityB) {
            this._dispatchSensorBetweenEntities(entityA, entityB, event, 'onSensorStay');
        }
    }

    onSensorExit(event: ISensorEvent2D): void {
        const bodyIdA = event.sensorBodyId;
        const bodyIdB = event.visitorBodyId;
        const key = makePairKey2D(bodyIdA, bodyIdB);
        this._activeTriggerPairs.delete(key);

        const entityA = this._resolveEntity(bodyIdA, event.sensorShapeId);
        const entityB = this._resolveEntity(bodyIdB, event.visitorShapeId);
        if (entityA && entityB) {
            this._dispatchSensorBetweenEntities(entityA, entityB, event, 'onSensorExit');
        }
    }

    onPreSolve(event: ICollisionEvent2D): void {
        const entityA = this._resolveEntity(event.bodyIdA, event.shapeIdA);
        const entityB = this._resolveEntity(event.bodyIdB, event.shapeIdB);
        if (!entityA || !entityB) return;

        const rbA = this._bodyIdToComponent.get(event.bodyIdA) ?? null;
        const rbB = this._bodyIdToComponent.get(event.bodyIdB) ?? null;
        const colA = this._shapeIdToCollider.get(event.shapeIdA) ?? null;
        const colB = this._shapeIdToCollider.get(event.shapeIdB) ?? null;
        this._preSolveIgnored = false;
        this._dispatchPreSolve(entityA, entityB, rbA, rbB, colA, colB, event);
        this._dispatchPreSolve(entityB, entityA, rbB, rbA, colB, colA, event);
    }

    dispose(): void {
        if (this._disposed) return;
        this._disposed = true;

        const stackIndex = bridge2DOwnerStack.indexOf(this);
        const ownedProviders = stackIndex === bridge2DOwnerStack.length - 1;
        if (stackIndex >= 0) {
            bridge2DOwnerStack.splice(stackIndex, 1);
        }
        if (ownedProviders) {
            installBridgeWorld2DProviders(bridge2DOwnerStack[bridge2DOwnerStack.length - 1] ?? null);
        }

        this._physicsWorld.setContactListener(null);
        this._bodyIdToComponent.clear();
        this._bodyIdToEntity.clear();
        this._shapeIdToCollider.clear();
        this._shapeIdToEntity.clear();
        this._componentToEntity.clear();
        this._activeContactPairs.clear();
        this._activeTriggerPairs.clear();
        this._jointOwners.clear();
        this._pendingJoints.clear();
        this._entityRefIndex.clear();
        this._componentRefIndex.clear();
        this._componentOwnerIndex.clear();
        this._physicsWorld[Symbol.dispose]();
    }

    // ── Internal ──────────────────────────────────────────────────────────

    private _registerNewComponents(): void {
        this._pruneDestroyedState();

        const entities = this._ecsWorld.getAllEntities();
        if (entities.length !== this._lastEntityCount) {
            this._lastEntityCount = entities.length;
            this._structureVersion += 1;
        }

        for (let index = 0; index < entities.length; index += 1) {
            const entity = entities[index] as unknown as AnyEntity;
            if (!entity.active || entity.isDestroyed) continue;

            // Resolved up front: component order inside an entity is not
            // guaranteed, and a collider added before its rigidbody must still
            // find the body it belongs to.
            const rigidbody = entity.getComponent(Rigidbody2D) ?? null;
            if (rigidbody) {
                if (ensureRigidbodyBody(rigidbody)) {
                    this._structureVersion += 1;
                }
                this._registerBody(rigidbody, entity);
            }

            // Colliders are tracked for completeness but event dispatch
            // goes through the entity's component list (same as 3D bridge).
            const components = entity.getAllComponents();
            for (let componentIndex = 0; componentIndex < components.length; componentIndex += 1) {
                const component = components[componentIndex] as unknown;

                if (component instanceof Collider2D) {
                    if (ensureColliderShape(component, rigidbody)) {
                        this._structureVersion += 1;
                    }
                    this._registeredColliders.add(component);
                    if (component.shapeId != null) {
                        this._shapeIdToCollider.set(component.shapeId, component);
                        this._shapeIdToEntity.set(component.shapeId, entity);
                    }
                } else if (component instanceof Joint2D) {
                    if (this._trackJoint(component, entity)) {
                        this._structureVersion += 1;
                    }
                }
            }
        }

        this._resolvePendingJoints();
    }

    /**
     * Drops bookkeeping for components whose owner is gone, and takes away the
     * solver constraint that a jointly-disabled component leaves behind (the
     * physics components have no onDisable hook of their own).
     */
    private _pruneDestroyedState(): void {
        // Entries whose entity died — the strong maps would otherwise
        // retain destroyed bodies until bridge disposal.
        for (const [rigidbody, entity] of this._componentToEntity) {
            if (entity.isDestroyed) {
                this._componentToEntity.delete(rigidbody);
                if (rigidbody.bodyId != null) {
                    this._bodyIdToComponent.delete(rigidbody.bodyId);
                }
            }
        }

        for (const [joint, entity] of this._jointOwners) {
            if (!entity.isDestroyed && !this._isDestroyed(joint)) {
                continue;
            }

            this._jointOwners.delete(joint);
            this._pendingJoints.delete(joint);
            if (this._resolvedJoints.delete(joint)) {
                this._structureVersion += 1;
            }
        }
    }

    private _isDestroyed(component: Component): boolean {
        return (component as unknown as DestroyStateProbe).state === 'destroyed';
    }

    private _registerBody(rigidbody: Rigidbody2D, entity: AnyEntity): void {
        const bodyId = rigidbody.bodyId;
        if (bodyId == null || this._registeredBodies.has(rigidbody)) {
            return;
        }

        this._registeredBodies.add(rigidbody);
        this._bodyIdToComponent.set(bodyId, rigidbody);
        this._bodyIdToEntity.set(bodyId, entity);
        this._componentToEntity.set(rigidbody, entity);
    }

    /**
     * Registers a joint with the reconciliation pass.
     *
     * @returns true when the pending or resolved bookkeeping changed, which is
     *   the signal that reference resolution is worth retrying.
     */
    private _trackJoint(joint: Joint2D, entity: AnyEntity): boolean {
        let changed = this._jointOwners.get(joint) !== entity;
        if (changed) {
            this._jointOwners.set(joint, entity);
        }

        if (!joint.enabled) {
            if (this._resolvedJoints.delete(joint)) {
                destroyJointConstraint(joint);
                changed = true;
            }
            if (this._pendingJoints.delete(joint)) {
                changed = true;
            }
            return changed;
        }

        if (joint.constraintId != null) {
            if (this._hasRegressedReference(joint)) {
                // The document re-authored the reference while a constraint was
                // live: the solver object still points at a body the scene no
                // longer names, so it must go and the joint must re-pend.
                destroyJointConstraint(joint);
                this._pendingJoints.add(joint);
                this._structureVersion += 1;
                return true;
            }
            this._resolvedJoints.add(joint);
            if (this._pendingJoints.delete(joint)) {
                changed = true;
            }
            return changed;
        }

        if (!this._pendingJoints.has(joint)) {
            this._pendingJoints.add(joint);
            changed = true;
        }

        return changed;
    }

    /** True when a live joint's reference fell back to an unresolved id. */
    private _hasRegressedReference(joint: Joint2D): boolean {
        if (readPendingBodyReference(joint) !== null) {
            return true;
        }

        if (joint instanceof GearJoint2D) {
            const pending = readPendingJointReferences(joint);
            if (pending.jointA !== null || pending.jointB !== null) {
                return true;
            }
        }

        return false;
    }

    /**
     * Resolves entity-id joint references and creates the constraints that the
     * components' own `start()` could not.
     *
     * Runs on structural change only. Entity/component creation and any real
     * progress on a joint are the events that can make an impossible constraint
     * possible, so a pending set that stopped making progress costs nothing to
     * leave in place.
     */
    private _resolvePendingJoints(): void {
        if (this._pendingJoints.size === 0) return;
        if (this._structureVersion === this._resolvedStructureVersion) return;

        this._resolvedStructureVersion = this._structureVersion;
        this._rebuildReferenceIndex();

        // Gear joints couple two other constraints, so they are resolved last —
        // inside the same pass — once their references own a constraintId.
        for (const joint of this._pendingJoints) {
            if (!(joint instanceof GearJoint2D)) {
                this._resolveJoint(joint);
            }
        }
        for (const joint of this._pendingJoints) {
            if (joint instanceof GearJoint2D) {
                this._resolveJoint(joint);
            }
        }
    }

    private _rebuildReferenceIndex(): void {
        this._entityRefIndex.clear();
        this._componentRefIndex.clear();
        this._componentOwnerIndex.clear();

        const entities = this._ecsWorld.getAllEntities();
        for (let index = 0; index < entities.length; index += 1) {
            const entity = entities[index] as unknown as AnyEntity;
            if (entity.isDestroyed) continue;

            this._indexEntityKey(entity.id, entity);
            this._indexEntityKey(entity.getComponent(PrefabNodeBinding)?.nodeId, entity);

            const components = entity.getAllComponents();
            for (let componentIndex = 0; componentIndex < components.length; componentIndex += 1) {
                const component = components[componentIndex];
                const componentId = component.id;
                if (typeof componentId !== 'string' || componentId.length === 0) {
                    continue;
                }
                this._componentRefIndex.set(componentId, component);
                this._componentOwnerIndex.set(componentId, entity);
            }
        }
    }

    private _indexEntityKey(key: unknown, entity: AnyEntity): void {
        if (typeof key === 'string' && key.length > 0 && !this._entityRefIndex.has(key)) {
            this._entityRefIndex.set(key, entity);
        }
    }

    private _findReferencedEntity(reference: string): AnyEntity | null {
        return this._entityRefIndex.get(reference) ?? this._componentOwnerIndex.get(reference) ?? null;
    }

    private _resolveJoint(joint: Joint2D): void {
        const entity = this._jointOwners.get(joint);
        if (!entity || entity.isDestroyed) {
            this._jointOwners.delete(joint);
            this._pendingJoints.delete(joint);
            return;
        }

        if (!entity.active || !joint.enabled) {
            return;
        }

        let progressed = false;

        const pendingBodyRef = readPendingBodyReference(joint);
        if (pendingBodyRef !== null) {
            const target = this._resolveRigidbodyRef(pendingBodyRef);
            if (target) {
                applyBodyReference(joint, target);
                progressed = true;
            }
        }

        if (joint instanceof GearJoint2D && this._resolveGearRefs(joint)) {
            progressed = true;
        }

        if (ensureJointConstraint(joint)) {
            this._resolvedJoints.add(joint);
            this._pendingJoints.delete(joint);
            this._structureVersion += 1;
            return;
        }

        if (progressed) {
            this._structureVersion += 1;
        }
    }

    private _resolveRigidbodyRef(reference: string): Rigidbody2D | null {
        const direct = this._componentRefIndex.get(reference);
        if (direct instanceof Rigidbody2D) {
            return direct;
        }

        const entity = this._findReferencedEntity(reference);
        if (!entity) {
            return null;
        }

        return entity.getComponent(Rigidbody2D) ?? null;
    }

    private _resolveGearRefs(gear: GearJoint2D): boolean {
        const pending = readPendingJointReferences(gear);
        const coupledA = this._asJointInstance(gear.jointA);
        const coupledB = this._asJointInstance(gear.jointB);
        const resolvedA = coupledA ?? (pending.jointA === null ? null : this._resolveJointRef(pending.jointA, gear));
        const resolvedB = coupledB ?? (pending.jointB === null ? null : this._resolveJointRef(pending.jointB, gear));

        return applyJointReferences(
            gear,
            resolvedA ?? null,
            resolvedB ?? null,
            pending.jointA,
            pending.jointB
        );
    }

    /** The getters are typed as component references but still hold authored ids. */
    private _asJointInstance(value: unknown): Joint2D | null {
        return value instanceof Joint2D ? value : null;
    }

    private _resolveJointRef(reference: string, gear: GearJoint2D): Joint2D | null {
        const direct = this._componentRefIndex.get(reference);
        if (direct instanceof Joint2D && direct !== gear) {
            return direct;
        }

        const entity = this._findReferencedEntity(reference);
        if (!entity) {
            return null;
        }

        const components = entity.getAllComponents();

        // A gear joint coupling another gear joint is never what an authored
        // node reference meant, so a plain joint wins when both exist.
        for (let index = 0; index < components.length; index += 1) {
            const component = components[index] as unknown;
            if (
                component instanceof Joint2D &&
                !(component instanceof GearJoint2D) &&
                component !== gear
            ) {
                return component;
            }
        }

        for (let index = 0; index < components.length; index += 1) {
            const component = components[index] as unknown;
            if (component instanceof Joint2D && component !== gear) {
                return component;
            }
        }

        return null;
    }

    private _resolveEntity(bodyId: BodyId, shapeId: ShapeId): AnyEntity | undefined {
        return this._bodyIdToEntity.get(bodyId) ?? this._shapeIdToEntity.get(shapeId);
    }

    private _dispatchCollisionBetweenEntities(
        entityA: AnyEntity,
        entityB: AnyEntity,
        event: ICollisionEvent2D,
        method: 'onCollisionEnter' | 'onCollisionStay' | 'onCollisionExit',
        contextMethod: 'onCollisionContextEnter' | 'onCollisionContextStay' | 'onCollisionContextExit'
    ): void {
        const rbA = this._bodyIdToComponent.get(event.bodyIdA) ?? null;
        const rbB = this._bodyIdToComponent.get(event.bodyIdB) ?? null;
        const colA = this._shapeIdToCollider.get(event.shapeIdA) ?? null;
        const colB = this._shapeIdToCollider.get(event.shapeIdB) ?? null;

        this._notifyEntityDirect(entityA, method, contextMethod, rbA, rbB, colA, colB, entityB, event);
        this._notifyEntityDirect(entityB, method, contextMethod, rbB, rbA, colB, colA, entityA, event);
    }

    private _notifyEntityDirect(
        selfEntity: AnyEntity,
        method: 'onCollisionEnter' | 'onCollisionStay' | 'onCollisionExit',
        contextMethod: 'onCollisionContextEnter' | 'onCollisionContextStay' | 'onCollisionContextExit',
        selfRb: Rigidbody2D | null,
        otherRb: Rigidbody2D | null,
        selfCollider: Collider2D | null,
        otherCollider: Collider2D | null,
        otherEntity: AnyEntity,
        event: ICollisionEvent2D
    ): void {
        const ctx = this._pooledContext;
        ctx.selfEntity = selfEntity;
        ctx.otherEntity = otherEntity;
        ctx.selfCollider = selfCollider;
        ctx.otherCollider = otherCollider;
        ctx.selfRigidbody = selfRb;
        ctx.otherRigidbody = otherRb;
        ctx.event = event;

        const velA = selfRb?.linearVelocity;
        const velB = otherRb?.linearVelocity;
        ctx.relativeVelocity.x = (velB?.x ?? 0) - (velA?.x ?? 0);
        ctx.relativeVelocity.y = (velB?.y ?? 0) - (velA?.y ?? 0);

        const isBodyA = selfRb !== null && event.bodyIdA === selfRb.bodyId;
        const manifold = event.manifold;
        const points = manifold?.points;
        let totalImpulse = 0;
        if (points && points.length > 0) {
            for (let i = 0; i < points.length; i++) {
                totalImpulse += Math.abs(points[i].normalImpulse ?? 0);
            }
            const pt = isBodyA ? points[0].localPointA : points[0].localPointB;
            ctx.contactPoint.x = pt?.x ?? 0;
            ctx.contactPoint.y = pt?.y ?? 0;
        } else {
            ctx.contactPoint.x = 0;
            ctx.contactPoint.y = 0;
        }
        const mNormal = manifold?.normal;
        const nSign = isBodyA ? 1 : -1;
        ctx.normal.x = (mNormal?.x ?? 0) * nSign;
        ctx.normal.y = (mNormal?.y ?? 0) * nSign;
        ctx.impulse = totalImpulse;

        const components = selfEntity.getAllComponents();
        for (let i = 0; i < components.length; i++) {
            const component = components[i];
            const handler = component as unknown as IPhysicsCollisionHandler2D;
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

    private _dispatchSensorBetweenEntities(
        entityA: AnyEntity,
        entityB: AnyEntity,
        event: ISensorEvent2D,
        method: 'onSensorEnter' | 'onSensorStay' | 'onSensorExit'
    ): void {
        const rbA = this._bodyIdToComponent.get(event.sensorBodyId) ?? null;
        const rbB = this._bodyIdToComponent.get(event.visitorBodyId) ?? null;
        const colA = this._shapeIdToCollider.get(event.sensorShapeId) ?? null;
        const colB = this._shapeIdToCollider.get(event.visitorShapeId) ?? null;
        this._notifySensorEntityDirect(entityA, entityB, method, rbA, rbB, colA, colB, event);
        this._notifySensorEntityDirect(entityB, entityA, method, rbB, rbA, colB, colA, event);
    }

    private _dispatchPreSolve(
        selfEntity: AnyEntity,
        otherEntity: AnyEntity,
        selfRb: Rigidbody2D | null,
        otherRb: Rigidbody2D | null,
        selfCollider: Collider2D | null,
        otherCollider: Collider2D | null,
        event: ICollisionEvent2D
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
        const solve: ContactSolveControl = {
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
            const handler = component as unknown as IPhysicsCollisionHandler2D;
            if (typeof handler.onPreSolve === 'function') {
                handler.onPreSolve.call(component, ctx, solve);
            }
        }
    }

    private _notifySensorEntityDirect(
        selfEntity: AnyEntity,
        otherEntity: AnyEntity,
        method: 'onSensorEnter' | 'onSensorStay' | 'onSensorExit',
        selfRb: Rigidbody2D | null,
        otherRb: Rigidbody2D | null,
        selfCollider: Collider2D | null,
        otherCollider: Collider2D | null,
        event: ISensorEvent2D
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
            const handler = component as unknown as IPhysicsCollisionHandler2D;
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

    private _dispatchSensorEvent(
        self: Rigidbody2D,
        other: Rigidbody2D,
        event: ISensorEvent2D,
        handler: 'onSensorEnter' | 'onSensorExit'
    ): void {
        this._notifySensorEntity(self, handler, other, event);
        this._notifySensorEntity(other, handler, self, event);
    }

    private _dispatchSensorStayEvent(
        self: Rigidbody2D,
        other: Rigidbody2D,
        event: ISensorEvent2D
    ): void {
        this._notifySensorEntity(self, 'onSensorStay', other, event);
        this._notifySensorEntity(other, 'onSensorStay', self, event);
    }

    private _notifyEntity(
        rigidbody: Rigidbody2D,
        method: 'onCollisionEnter' | 'onCollisionStay' | 'onCollisionExit',
        other: Rigidbody2D,
        event: ICollisionEvent2D
    ): void {
        const entity = this._componentToEntity.get(rigidbody);
        if (!entity) return;

        for (const component of entity.getAllComponents()) {
            const handler = component as unknown as IPhysicsCollisionHandler2D;
            const fn = handler[method];
            if (typeof fn === 'function') {
                fn.call(component, other, event);
            }
        }
    }

    private _notifySensorEntity(
        rigidbody: Rigidbody2D,
        method: 'onSensorEnter' | 'onSensorStay' | 'onSensorExit',
        other: Rigidbody2D,
        event: ISensorEvent2D
    ): void {
        const entity = this._componentToEntity.get(rigidbody);
        if (!entity) return;

        const triggerAlias =
            method === 'onSensorEnter'
                ? 'onTriggerEnter'
                : method === 'onSensorStay'
                  ? 'onTriggerStay'
                  : 'onTriggerExit';

        for (const component of entity.getAllComponents()) {
            const handler = component as unknown as IPhysicsCollisionHandler2D;
            const fn = handler[method];
            if (typeof fn === 'function') {
                fn.call(component, other, event);
            }
            const aliasFn = handler[triggerAlias];
            if (typeof aliasFn === 'function') {
                aliasFn.call(component, other, event);
            }
        }
    }
}

export function createPhysicsBridge2DSystems(
    ecsWorld: AnyWorld,
    options?: PhysicsBridge2DOptions
): { bridge: PhysicsBridge2D; system: GameLoopSystem<SceneLoopState> } {
    const bridge = new PhysicsBridge2D(ecsWorld, options);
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
