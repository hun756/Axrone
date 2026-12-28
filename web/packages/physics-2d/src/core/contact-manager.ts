import type { IVec2Like } from '@axrone/numeric';
import type {
    ContactId,
    BodyId,
    ShapeId,
    ManifoldId,
    IContactManifold2D,
    IContactListener2D,
    ICollisionFilter,
    IMaterial,
    ISensorEvent2D,
    ICollisionEvent2D,
} from '../types';
import { CollisionEventType, SensorEventType } from '../types';
import { PhysicsError, assertCapacity, assertFound } from './foundation';

const CONTACT_DATA_STRIDE = 16;
const WARM_START_DATA_STRIDE = 8;
const CONTACT_FLAG_ENABLED = 1;
const CONTACT_FLAG_TOUCHING = 2;

const EMPTY_CONTACT_ITERATOR: IterableIterator<ContactId> = [][Symbol.iterator]() as IterableIterator<ContactId>;

const enum ContactDataOffset {
    FRICTION = 0,
    RESTITUTION = 1,
    TANGENT_SPEED = 2,
    NORMAL_X = 3,
    NORMAL_Y = 4,
    POINT_0_LOCAL_A_X = 5,
    POINT_0_LOCAL_A_Y = 6,
    POINT_0_LOCAL_B_X = 7,
    POINT_0_LOCAL_B_Y = 8,
    POINT_0_SEPARATION = 9,
    POINT_1_LOCAL_A_X = 10,
    POINT_1_LOCAL_A_Y = 11,
    POINT_1_LOCAL_B_X = 12,
    POINT_1_LOCAL_B_Y = 13,
    POINT_1_SEPARATION = 14,
    POINT_COUNT = 15,
}

export class ContactManager2D implements Disposable {
    private _nextContactId: number = 1;
    // EF#2: Separate manifold counter — eliminates unsafe ContactId→ManifoldId cast
    private _nextManifoldId: number = 1;
    private _contactCount: number = 0;
    private readonly _maxContacts: number;

    private readonly _contactMetadata: Map<
        ContactId,
        {
            bodyIdA: BodyId;
            bodyIdB: BodyId;
            shapeIdA: ShapeId;
            shapeIdB: ShapeId;
            manifoldId: ManifoldId;
        }
    >;

    private readonly _contactData: Float64Array;
    private readonly _contactFlags: Uint8Array;
    private readonly _contactIndices: Int32Array;
    private readonly _warmStartData: Float64Array;

    private readonly _contactIdToIndex: Map<ContactId, number>;
    private readonly _bodyToContacts: Map<BodyId, Set<ContactId>>;

    private _contactListener: IContactListener2D | null = null;
    private _collisionFilter: ICollisionFilter | null = null;
    private _sensorChecker: ((shapeId: ShapeId) => boolean) | null = null;
    private _disposed: boolean = false;
    private readonly _freeIndices: number[] = [];

    /**
     * Reusable mutable sensor Stay event — 0 allocation per step.
     * Listeners MUST NOT retain references beyond the callback invocation.
     */
    private _staySensorEvent: { -readonly [K in keyof ISensorEvent2D]: ISensorEvent2D[K] } | null = null;

    /**
     * Reusable mutable collision Stay event — 0 allocation per step.
     * Listeners MUST NOT retain references beyond the callback invocation.
     */
    private _stayCollisionEvent: { -readonly [K in keyof ICollisionEvent2D]: ICollisionEvent2D[K] } | null = null;

    constructor(maxContacts: number = 4096) {
        this._maxContacts = maxContacts;

        this._contactMetadata = new Map();

        this._contactData = new Float64Array(maxContacts * 16);
        this._contactFlags = new Uint8Array(maxContacts);
        this._contactIndices = new Int32Array(maxContacts * 2);
        this._warmStartData = new Float64Array(maxContacts * 8);

        this._contactIdToIndex = new Map();
        this._bodyToContacts = new Map();
    }

    get contactCount(): number {
        return this._contactCount;
    }

    createContact(
        shapeIdA: ShapeId,
        shapeIdB: ShapeId,
        bodyIdA: BodyId,
        bodyIdB: BodyId,
        materialA?: IMaterial,
        materialB?: IMaterial
    ): ContactId {
        this._assertNotDisposed();

        if (this._collisionFilter && !this._collisionFilter.shouldCollide(shapeIdA, shapeIdB)) {
            return 0 as ContactId;
        }

        if (this._contactCount >= this._maxContacts && this._freeIndices.length === 0) {
            throw new PhysicsError(
                'Contact capacity exceeded',
                'CAPACITY_EXCEEDED'
            );
        }

        const contactId = this._nextContactId++ as ContactId;
        const index = this._allocateIndex();

        this._contactIdToIndex.set(contactId, index);

        this._contactMetadata.set(contactId, {
            bodyIdA,
            bodyIdB,
            shapeIdA,
            shapeIdB,
            manifoldId: this._nextManifoldId++ as ManifoldId,
        });

        // Combine materials: sqrt for friction, max for restitution
        const friction = materialA && materialB
            ? Math.sqrt(materialA.friction * materialB.friction)
            : 0.2;
        const restitution = materialA && materialB
            ? Math.max(materialA.restitution, materialB.restitution)
            : 0.0;

        const dataOffset = index * CONTACT_DATA_STRIDE;
        this._contactData[dataOffset + ContactDataOffset.FRICTION] = friction;
        this._contactData[dataOffset + ContactDataOffset.RESTITUTION] = restitution;
        this._contactData[dataOffset + ContactDataOffset.TANGENT_SPEED] = 0.0;
        this._contactData[dataOffset + ContactDataOffset.NORMAL_X] = 0;
        this._contactData[dataOffset + ContactDataOffset.NORMAL_Y] = 0;
        this._contactData[dataOffset + ContactDataOffset.POINT_0_LOCAL_A_X] = 0;
        this._contactData[dataOffset + ContactDataOffset.POINT_0_LOCAL_A_Y] = 0;
        this._contactData[dataOffset + ContactDataOffset.POINT_0_LOCAL_B_X] = 0;
        this._contactData[dataOffset + ContactDataOffset.POINT_0_LOCAL_B_Y] = 0;
        this._contactData[dataOffset + ContactDataOffset.POINT_0_SEPARATION] = 0;
        this._contactData[dataOffset + ContactDataOffset.POINT_1_LOCAL_A_X] = 0;
        this._contactData[dataOffset + ContactDataOffset.POINT_1_LOCAL_A_Y] = 0;
        this._contactData[dataOffset + ContactDataOffset.POINT_1_LOCAL_B_X] = 0;
        this._contactData[dataOffset + ContactDataOffset.POINT_1_LOCAL_B_Y] = 0;
        this._contactData[dataOffset + ContactDataOffset.POINT_1_SEPARATION] = 0;
        this._contactData[dataOffset + ContactDataOffset.POINT_COUNT] = 0;

        const warmOffset = index * WARM_START_DATA_STRIDE;
        this._warmStartData.fill(0, warmOffset, warmOffset + WARM_START_DATA_STRIDE);

        this._contactFlags[index] = CONTACT_FLAG_ENABLED;
        this._contactIndices[index * 2] = 0;
        this._contactIndices[index * 2 + 1] = 0;

        this._addToBody(bodyIdA, contactId);
        this._addToBody(bodyIdB, contactId);

        this._contactCount++;

        return contactId;
    }

    destroyContact(contactId: ContactId): void {
        this._assertNotDisposed();

        const index = this._contactIdToIndex.get(contactId);
        if (index === undefined) {
            return;
        }

        const metadata = this._contactMetadata.get(contactId)!;
        const wasTouching = (this._contactFlags[index] & CONTACT_FLAG_TOUCHING) !== 0;

        if (wasTouching && this._contactListener) {
            const isSensor = this._isSensorContact(metadata.shapeIdA, metadata.shapeIdB);
            const timestamp = performance.now();

            if (isSensor) {
                const { sensorBodyId, sensorShapeId, visitorBodyId, visitorShapeId } =
                    this._resolveSensorVisitor(metadata.bodyIdA, metadata.bodyIdB, metadata.shapeIdA, metadata.shapeIdB);
                if (this._contactListener.onSensorExit) {
                    this._contactListener.onSensorExit({
                        type: SensorEventType.Exit,
                        sensorBodyId,
                        sensorShapeId,
                        visitorBodyId,
                        visitorShapeId,
                        timestamp,
                    });
                }
            } else if (this._contactListener.onCollisionEnd) {
                this._contactListener.onCollisionEnd({
                    type: CollisionEventType.End,
                    bodyIdA: metadata.bodyIdA,
                    bodyIdB: metadata.bodyIdB,
                    shapeIdA: metadata.shapeIdA,
                    shapeIdB: metadata.shapeIdB,
                    manifold: this._buildManifoldFromContact(contactId, index),
                    timestamp,
                });
            }
        }

        this._removeFromBody(metadata.bodyIdA, contactId);
        this._removeFromBody(metadata.bodyIdB, contactId);

        this._contactMetadata.delete(contactId);
        this._contactIdToIndex.delete(contactId);
        this._freeIndices.push(index);
        this._contactCount--;
    }

    updateContact(contactId: ContactId, manifold: IContactManifold2D): void {
        const index = this._contactIdToIndex.get(contactId);
        if (index === undefined) return;

        const wasTouching = (this._contactFlags[index] & CONTACT_FLAG_TOUCHING) !== 0;
        const isTouching = manifold.pointCount > 0;

        let flags = this._contactFlags[index];
        if (isTouching) flags |= CONTACT_FLAG_TOUCHING;
        else flags &= ~CONTACT_FLAG_TOUCHING;
        this._contactFlags[index] = flags;

        const offset = index * CONTACT_DATA_STRIDE;
        this._contactData[offset + ContactDataOffset.NORMAL_X] = manifold.normal.x;
        this._contactData[offset + ContactDataOffset.NORMAL_Y] = manifold.normal.y;
        this._contactData[offset + ContactDataOffset.POINT_COUNT] = manifold.pointCount;

        if (manifold.pointCount > 0) {
            this._contactData[offset + ContactDataOffset.POINT_0_LOCAL_A_X] = manifold.points[0].localPointA.x;
            this._contactData[offset + ContactDataOffset.POINT_0_LOCAL_A_Y] = manifold.points[0].localPointA.y;
            this._contactData[offset + ContactDataOffset.POINT_0_LOCAL_B_X] = manifold.points[0].localPointB.x;
            this._contactData[offset + ContactDataOffset.POINT_0_LOCAL_B_Y] = manifold.points[0].localPointB.y;
            this._contactData[offset + ContactDataOffset.POINT_0_SEPARATION] = manifold.points[0].separation;
        }

        if (manifold.pointCount > 1) {
            this._contactData[offset + ContactDataOffset.POINT_1_LOCAL_A_X] = manifold.points[1].localPointA.x;
            this._contactData[offset + ContactDataOffset.POINT_1_LOCAL_A_Y] = manifold.points[1].localPointA.y;
            this._contactData[offset + ContactDataOffset.POINT_1_LOCAL_B_X] = manifold.points[1].localPointB.x;
            this._contactData[offset + ContactDataOffset.POINT_1_LOCAL_B_Y] = manifold.points[1].localPointB.y;
            this._contactData[offset + ContactDataOffset.POINT_1_SEPARATION] = manifold.points[1].separation;
        }

        const metadata = this._contactMetadata.get(contactId);
        if (metadata) {
            const timestamp = performance.now();
            const isSensor = this._isSensorContact(metadata.shapeIdA, metadata.shapeIdB);

            if (isSensor) {
                this._dispatchSensorUpdate(metadata, isTouching, wasTouching, timestamp);
            } else {
                this._dispatchCollisionUpdate(metadata, manifold, isTouching, wasTouching, timestamp);
            }
        }
    }

    private _dispatchSensorUpdate(
        metadata: { bodyIdA: BodyId; bodyIdB: BodyId; shapeIdA: ShapeId; shapeIdB: ShapeId },
        isTouching: boolean,
        wasTouching: boolean,
        timestamp: number
    ): void {
        if (!this._contactListener) return;

        const { sensorBodyId, sensorShapeId, visitorBodyId, visitorShapeId } =
            this._resolveSensorVisitor(metadata.bodyIdA, metadata.bodyIdB, metadata.shapeIdA, metadata.shapeIdB);

        if (isTouching && !wasTouching) {
            this._contactListener.onSensorEnter?.({
                type: SensorEventType.Enter,
                sensorBodyId,
                sensorShapeId,
                visitorBodyId,
                visitorShapeId,
                timestamp,
            });
        } else if (!isTouching && wasTouching) {
            this._contactListener.onSensorExit?.({
                type: SensorEventType.Exit,
                sensorBodyId,
                sensorShapeId,
                visitorBodyId,
                visitorShapeId,
                timestamp,
            });
        } else if (isTouching && wasTouching) {
            if (!this._staySensorEvent) {
                this._staySensorEvent = {
                    type: SensorEventType.Stay,
                    sensorBodyId,
                    sensorShapeId,
                    visitorBodyId,
                    visitorShapeId,
                    timestamp,
                };
            } else {
                this._staySensorEvent.sensorBodyId = sensorBodyId;
                this._staySensorEvent.sensorShapeId = sensorShapeId;
                this._staySensorEvent.visitorBodyId = visitorBodyId;
                this._staySensorEvent.visitorShapeId = visitorShapeId;
                this._staySensorEvent.timestamp = timestamp;
            }
            this._contactListener.onSensorStay?.(this._staySensorEvent);
        }
    }

    private _dispatchCollisionUpdate(
        metadata: { bodyIdA: BodyId; bodyIdB: BodyId; shapeIdA: ShapeId; shapeIdB: ShapeId },
        manifold: IContactManifold2D,
        isTouching: boolean,
        wasTouching: boolean,
        timestamp: number
    ): void {
        if (!this._contactListener) return;

        if (isTouching && !wasTouching) {
            const beginEvent = {
                type: CollisionEventType.Begin,
                bodyIdA: metadata.bodyIdA,
                bodyIdB: metadata.bodyIdB,
                shapeIdA: metadata.shapeIdA,
                shapeIdB: metadata.shapeIdB,
                manifold,
                timestamp,
            };
            this._contactListener.onPreSolve?.(beginEvent, manifold);
            this._contactListener.onCollisionBegin?.(beginEvent);
        } else if (!isTouching && wasTouching) {
            this._contactListener.onCollisionEnd?.({
                type: CollisionEventType.End,
                bodyIdA: metadata.bodyIdA,
                bodyIdB: metadata.bodyIdB,
                shapeIdA: metadata.shapeIdA,
                shapeIdB: metadata.shapeIdB,
                manifold,
                timestamp,
            });
        } else if (isTouching && wasTouching) {
            if (!this._stayCollisionEvent) {
                this._stayCollisionEvent = {
                    type: CollisionEventType.Stay,
                    bodyIdA: metadata.bodyIdA,
                    bodyIdB: metadata.bodyIdB,
                    shapeIdA: metadata.shapeIdA,
                    shapeIdB: metadata.shapeIdB,
                    manifold,
                    timestamp,
                };
            } else {
                this._stayCollisionEvent.bodyIdA = metadata.bodyIdA;
                this._stayCollisionEvent.bodyIdB = metadata.bodyIdB;
                this._stayCollisionEvent.shapeIdA = metadata.shapeIdA;
                this._stayCollisionEvent.shapeIdB = metadata.shapeIdB;
                (this._stayCollisionEvent as { manifold: IContactManifold2D }).manifold = manifold;
                this._stayCollisionEvent.timestamp = timestamp;
            }
            this._contactListener.onPreSolve?.(this._stayCollisionEvent, manifold);
            this._contactListener.onCollisionStay?.(this._stayCollisionEvent);
        }
    }

    private _buildManifoldFromContact(contactId: ContactId, index: number): IContactManifold2D {
        const metadata = this._contactMetadata.get(contactId);
        const offset = index * CONTACT_DATA_STRIDE;
        const pointCount = this._contactData[offset + ContactDataOffset.POINT_COUNT];

        return {
            id: metadata?.manifoldId ?? (this._nextManifoldId++ as ManifoldId),
            bodyIdA: metadata?.bodyIdA ?? (0 as BodyId),
            bodyIdB: metadata?.bodyIdB ?? (0 as BodyId),
            shapeIdA: metadata?.shapeIdA ?? (0 as ShapeId),
            shapeIdB: metadata?.shapeIdB ?? (0 as ShapeId),
            normal: { x: this._contactData[offset + ContactDataOffset.NORMAL_X], y: this._contactData[offset + ContactDataOffset.NORMAL_Y] },
            pointCount,
            points: [],
        };
    }

    getWarmStartImpulse(
        contactId: ContactId,
        pointIndex: number
    ): { normalImpulse: number; tangentImpulse: number } {
        const index = this._contactIdToIndex.get(contactId);
        if (index === undefined) return { normalImpulse: 0, tangentImpulse: 0 };

        const offset = index * WARM_START_DATA_STRIDE + pointIndex * 4;
        return {
            normalImpulse: this._warmStartData[offset],
            tangentImpulse: this._warmStartData[offset + 1],
        };
    }

    setWarmStartImpulse(
        contactId: ContactId,
        pointIndex: number,
        normalImpulse: number,
        tangentImpulse: number
    ): void {
        const index = this._contactIdToIndex.get(contactId);
        if (index === undefined) return;

        const offset = index * WARM_START_DATA_STRIDE + pointIndex * 4;
        this._warmStartData[offset] = normalImpulse;
        this._warmStartData[offset + 1] = tangentImpulse;
        this._warmStartData[offset + 2] = 0;
        this._warmStartData[offset + 3] = 0;
    }

    getContactData(contactId: ContactId): {
        friction: number;
        restitution: number;
        normal: IVec2Like;
        pointCount: number;
        point0: { localA: IVec2Like; localB: IVec2Like; separation: number };
        point1?: { localA: IVec2Like; localB: IVec2Like; separation: number };
    } | null {
        const index = this._contactIdToIndex.get(contactId);
        if (index === undefined) return null;

        const offset = index * CONTACT_DATA_STRIDE;
        const pointCount = this._contactData[offset + ContactDataOffset.POINT_COUNT];

        return {
            friction: this._contactData[offset + ContactDataOffset.FRICTION],
            restitution: this._contactData[offset + ContactDataOffset.RESTITUTION],
            normal: { x: this._contactData[offset + ContactDataOffset.NORMAL_X], y: this._contactData[offset + ContactDataOffset.NORMAL_Y] },
            pointCount,
            point0: {
                localA: { x: this._contactData[offset + ContactDataOffset.POINT_0_LOCAL_A_X], y: this._contactData[offset + ContactDataOffset.POINT_0_LOCAL_A_Y] },
                localB: { x: this._contactData[offset + ContactDataOffset.POINT_0_LOCAL_B_X], y: this._contactData[offset + ContactDataOffset.POINT_0_LOCAL_B_Y] },
                separation: this._contactData[offset + ContactDataOffset.POINT_0_SEPARATION],
            },
            point1:
                pointCount > 1
                    ? {
                          localA: {
                              x: this._contactData[offset + ContactDataOffset.POINT_1_LOCAL_A_X],
                              y: this._contactData[offset + ContactDataOffset.POINT_1_LOCAL_A_Y],
                          },
                          localB: {
                              x: this._contactData[offset + ContactDataOffset.POINT_1_LOCAL_B_X],
                              y: this._contactData[offset + ContactDataOffset.POINT_1_LOCAL_B_Y],
                          },
                          separation: this._contactData[offset + ContactDataOffset.POINT_1_SEPARATION],
                      }
                    : undefined,
        };
    }

    setContactListener(listener: IContactListener2D | null): void {
        this._contactListener = listener;
    }

    /**
     * Set a callback that determines whether a shape is a sensor.
     * Used by the contact manager to route events to sensor vs collision listeners.
     */
    setSensorChecker(checker: ((shapeId: ShapeId) => boolean) | null): void {
        this._sensorChecker = checker;
    }

    private _isSensorContact(shapeIdA: ShapeId, shapeIdB: ShapeId): boolean {
        if (!this._sensorChecker) return false;
        return this._sensorChecker(shapeIdA) || this._sensorChecker(shapeIdB);
    }

    private _resolveSensorVisitor(
        bodyIdA: BodyId,
        bodyIdB: BodyId,
        shapeIdA: ShapeId,
        shapeIdB: ShapeId
    ): { sensorBodyId: BodyId; sensorShapeId: ShapeId; visitorBodyId: BodyId; visitorShapeId: ShapeId } {
        const aIsSensor = this._sensorChecker ? this._sensorChecker(shapeIdA) : false;
        return aIsSensor
            ? { sensorBodyId: bodyIdA, sensorShapeId: shapeIdA, visitorBodyId: bodyIdB, visitorShapeId: shapeIdB }
            : { sensorBodyId: bodyIdB, sensorShapeId: shapeIdB, visitorBodyId: bodyIdA, visitorShapeId: shapeIdA };
    }

    setCollisionFilter(filter: ICollisionFilter | null): void {
        this._collisionFilter = filter;
    }

    getContactBodies(contactId: ContactId): { bodyIdA: BodyId; bodyIdB: BodyId } | null {
        const data = this._contactMetadata.get(contactId);
        if (!data) return null;
        return { bodyIdA: data.bodyIdA, bodyIdB: data.bodyIdB };
    }

    getContactShapes(contactId: ContactId): { shapeIdA: ShapeId; shapeIdB: ShapeId } | null {
        const data = this._contactMetadata.get(contactId);
        if (!data) return null;
        return { shapeIdA: data.shapeIdA, shapeIdB: data.shapeIdB };
    }

    getContactsForBody(bodyId: BodyId): IterableIterator<ContactId> {
        const contacts = this._bodyToContacts.get(bodyId);
        if (!contacts) {
            return EMPTY_CONTACT_ITERATOR;
        }
        return contacts.values();
    }

    private _allocateIndex(): number {
        if (this._freeIndices.length > 0) {
            return this._freeIndices.pop()!;
        }
        return this._contactCount;
    }

    private _addToBody(bodyId: BodyId, contactId: ContactId): void {
        let contacts = this._bodyToContacts.get(bodyId);
        if (!contacts) {
            contacts = new Set();
            this._bodyToContacts.set(bodyId, contacts);
        }
        contacts.add(contactId);
    }

    private _removeFromBody(bodyId: BodyId, contactId: ContactId): void {
        const contacts = this._bodyToContacts.get(bodyId);
        if (contacts) {
            contacts.delete(contactId);
            if (contacts.size === 0) {
                this._bodyToContacts.delete(bodyId);
            }
        }
    }

    private _assertNotDisposed(): void {
        if (this._disposed) {
            throw new PhysicsError('Manager is disposed', 'INVALID_STATE');
        }
    }

    [Symbol.dispose](): void {
        if (this._disposed) return;
        this._disposed = true;
        this._contactMetadata.clear();
        this._contactIdToIndex.clear();
        this._bodyToContacts.clear();
    }
}