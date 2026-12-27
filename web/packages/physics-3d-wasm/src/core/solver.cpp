#include "core/solver.h"

#include "core/constraints.h"
#include "platform/job_system.h"
#include "platform/math.h"
#include "platform/simd.h"

namespace axrone::physics {

namespace {

float angularTerm(const World& world, int32_t id, const Vec3& r, const Vec3& normal) {
    const Vec3 torque = cross(r, normal);
    const Vec3 local = world.bodies[id].rotation.transposeTransform(torque);
    const Vec3 inertia = world.bodies[id].invInertia;
    return local.x * local.x * inertia.x +
           local.y * local.y * inertia.y +
           local.z * local.z * inertia.z;
}

void applyImpulse(World& world, int32_t id, const Vec3& impulse, const Vec3& r) {
    Body& body = world.bodies[id];
    world.velocities[id] += impulse * body.invMass;
    world.angularVelocities[id] += worldInvInertiaMul(body, cross(r, impulse));
}

void applyPositionImpulse(World& world, int32_t id, const Vec3& impulse, const Vec3& r) {
    Body& body = world.bodies[id];
    const float invMass = body.invMass;
    const Vec3 inertia = body.invInertia;
    if (invMass == 0.0f && inertia.x == 0.0f && inertia.y == 0.0f && inertia.z == 0.0f) {
        return;
    }

    Transform& transform = world.transforms[id];
    transform.px += impulse.x * invMass;
    transform.py += impulse.y * invMass;
    transform.pz += impulse.z * invMass;

    if (inertia.x == 0.0f && inertia.y == 0.0f && inertia.z == 0.0f) {
        return;
    }

    integrateRotation(transform, worldInvInertiaMul(body, cross(r, impulse)), 1.0f);
    refreshBodyRotation(world, id);
}

Vec3 relativeVelocity(const World& world, const Contact& contact) {
    return (world.velocities[contact.b] + cross(world.angularVelocities[contact.b], contact.rb)) -
           (world.velocities[contact.a] + cross(world.angularVelocities[contact.a], contact.ra));
}

}

AXRONE_PHYSICS_INLINE bool hasAngularInertia(const Body& body) noexcept {
    return body.invInertia.x != 0.0f || body.invInertia.y != 0.0f || body.invInertia.z != 0.0f;
}

AXRONE_PHYSICS_INLINE void prepareSingleContactGeometry(World& world, int32_t k) noexcept {
    Contact& contact = world.contacts[k];
    if (contact.sensor != 0) {
        return;
    }
    const int32_t a = contact.a;
    const int32_t b = contact.b;
    const Body& bodyA = world.bodies[a];
    const Body& bodyB = world.bodies[b];
    const float invMassA = bodyA.invMass;
    const float invMassB = bodyB.invMass;
    const float inverseMassSum = invMassA + invMassB;
    const bool angActiveA = hasAngularInertia(bodyA);
    const bool angActiveB = hasAngularInertia(bodyB);

    Vec3 angNA;
    Vec3 angNB;
    float normalMass = inverseMassSum;
    if (angActiveA) {
        const Vec3 rnA = cross(contact.ra, contact.normal);
        angNA = worldInvInertiaMul(bodyA, rnA);
        normalMass += dot(rnA, angNA);
    }
    if (angActiveB) {
        const Vec3 rnB = cross(contact.rb, contact.normal);
        angNB = worldInvInertiaMul(bodyB, rnB);
        normalMass += dot(rnB, angNB);
    }
    contact.massN = normalMass > kEps ? 1.0f / normalMass : 0.0f;

    Vec3 tangent1;
    if (fabsf(contact.normal.x) < kTangentThreshold) {
        tangent1 = Vec3(0.0f, contact.normal.z, -contact.normal.y);
    } else {
        tangent1 = Vec3(-contact.normal.z, 0.0f, contact.normal.x);
    }
    contact.t1 = normalize(tangent1);
    contact.t2 = cross(contact.normal, contact.t1);

    Vec3 angT1A;
    Vec3 angT1B;
    float tangent1Mass = inverseMassSum;
    if (angActiveA) {
        const Vec3 rt1A = cross(contact.ra, contact.t1);
        angT1A = worldInvInertiaMul(bodyA, rt1A);
        tangent1Mass += dot(rt1A, angT1A);
    }
    if (angActiveB) {
        const Vec3 rt1B = cross(contact.rb, contact.t1);
        angT1B = worldInvInertiaMul(bodyB, rt1B);
        tangent1Mass += dot(rt1B, angT1B);
    }
    contact.massT1 = tangent1Mass > kEps ? 1.0f / tangent1Mass : 0.0f;

    Vec3 angT2A;
    Vec3 angT2B;
    float tangent2Mass = inverseMassSum;
    if (angActiveA) {
        const Vec3 rt2A = cross(contact.ra, contact.t2);
        angT2A = worldInvInertiaMul(bodyA, rt2A);
        tangent2Mass += dot(rt2A, angT2A);
    }
    if (angActiveB) {
        const Vec3 rt2B = cross(contact.rb, contact.t2);
        angT2B = worldInvInertiaMul(bodyB, rt2B);
        tangent2Mass += dot(rt2B, angT2B);
    }
    contact.massT2 = tangent2Mass > kEps ? 1.0f / tangent2Mass : 0.0f;

    SolverContact& sc = world.solverContacts[k];
    sc.angNA = angNA;
    sc.angNB = angNB;
    sc.angT1A = angT1A;
    sc.angT1B = angT1B;
    sc.angT2A = angT2A;
    sc.angT2B = angT2B;
    sc.invMassA = invMassA;
    sc.invMassB = invMassB;
}

#if !defined(__wasm__) || defined(__wasm_atomics__)
void prepareContactsWorker(void* rawCtx, int32_t workerIndex, int32_t workerCount) noexcept {
    World& world = *static_cast<World*>(rawCtx);
    const int32_t count = world.contactCount;
    const int32_t start = static_cast<int32_t>((static_cast<int64_t>(workerIndex) * count) / workerCount);
    const int32_t end = static_cast<int32_t>((static_cast<int64_t>(workerIndex + 1) * count) / workerCount);
    for (int32_t k = start; k < end; ++k) {
        prepareSingleContactGeometry(world, k);
    }
}
#endif

void prepareContacts(World& world) {
    const int32_t count = world.contactCount;
#if !defined(__wasm__) || defined(__wasm_atomics__)
    if (world.jobSystem != nullptr && world.jobSystem->workerCount > 1 && count >= 128) {
        world.jobSystem->dispatch(&prepareContactsWorker, &world);
    } else
#endif
    {
        for (int32_t k = 0; k < count; ++k) {
            prepareSingleContactGeometry(world, k);
        }
    }

    for (int32_t k = 0; k < count; ++k) {
        Contact& contact = world.contacts[k];
        const Vec3 relative = relativeVelocity(world, contact);
        const float normalVelocity = dot(relative, contact.normal);
        contact.velocityBias = (contact.restitution > 0.0f && normalVelocity < -kRestitutionThreshold)
            ? -contact.restitution * normalVelocity
            : 0.0f;

        if (contact.impN != 0.0f || contact.impT1 != 0.0f || contact.impT2 != 0.0f) {
            const Vec3 impulse = contact.normal * contact.impN +
                                 contact.t1 * contact.impT1 +
                                 contact.t2 * contact.impT2;
            applyImpulse(world, contact.a, -impulse, contact.ra);
            applyImpulse(world, contact.b, impulse, contact.rb);
        }
    }
}

AXRONE_PHYSICS_INLINE void solveSingleContactVelocity(World& world, int32_t k) noexcept {
    Contact& contact = world.contacts[k];
    if (contact.sensor != 0) {
        return;
    }
    const int32_t a = contact.a;
    const int32_t b = contact.b;
    const SolverContact& sc = world.solverContacts[k];

    Vec3 vA = world.velocities[a];
    Vec3 wA = world.angularVelocities[a];
    Vec3 vB = world.velocities[b];
    Vec3 wB = world.angularVelocities[b];

    Vec3 rel = (vB + cross(wB, contact.rb)) - (vA + cross(wA, contact.ra));
    const float normalVelocity = dot(rel, contact.normal);
    const float prevN = contact.impN;
    float totalN = prevN + (contact.velocityBias - normalVelocity) * contact.massN;
    if (totalN < 0.0f) {
        totalN = 0.0f;
    }
    const float lambdaN = totalN - prevN;
    contact.impN = totalN;

    const Vec3 impN = contact.normal * lambdaN;
    vA -= impN * sc.invMassA;
    vB += impN * sc.invMassB;
    wA -= sc.angNA * lambdaN;
    wB += sc.angNB * lambdaN;

    const float maxFriction = contact.friction * totalN;

    rel = (vB + cross(wB, contact.rb)) - (vA + cross(wA, contact.ra));
    const float t1Vel = dot(rel, contact.t1);
    const float prevT1 = contact.impT1;
    const float totalT1 = clampf(prevT1 - t1Vel * contact.massT1, -maxFriction, maxFriction);
    const float lambdaT1 = totalT1 - prevT1;
    contact.impT1 = totalT1;

    const Vec3 impT1 = contact.t1 * lambdaT1;
    vA -= impT1 * sc.invMassA;
    vB += impT1 * sc.invMassB;
    wA -= sc.angT1A * lambdaT1;
    wB += sc.angT1B * lambdaT1;

    rel = (vB + cross(wB, contact.rb)) - (vA + cross(wA, contact.ra));
    const float t2Vel = dot(rel, contact.t2);
    const float prevT2 = contact.impT2;
    const float totalT2 = clampf(prevT2 - t2Vel * contact.massT2, -maxFriction, maxFriction);
    const float lambdaT2 = totalT2 - prevT2;
    contact.impT2 = totalT2;

    const Vec3 impT2 = contact.t2 * lambdaT2;
    vA -= impT2 * sc.invMassA;
    vB += impT2 * sc.invMassB;
    wA -= sc.angT2A * lambdaT2;
    wB += sc.angT2B * lambdaT2;

    world.velocities[a] = vA;
    world.angularVelocities[a] = wA;
    world.velocities[b] = vB;
    world.angularVelocities[b] = wB;
}

// Manifold-level register caching: contiguous contacts sharing the same (a, b) pair
// keep velocities in registers across all 1..4 manifold points, writing back once.
AXRONE_PHYSICS_INLINE void solveContiguousContactsVelocity(World& world, int32_t startIdx, int32_t endIdx) noexcept {
    int32_t k = startIdx;
    while (k < endIdx) {
        Contact& first = world.contacts[k];
        if (first.sensor != 0) {
            ++k;
            continue;
        }
        const int32_t a = first.a;
        const int32_t b = first.b;
        Vec3 vA = world.velocities[a];
        Vec3 wA = world.angularVelocities[a];
        Vec3 vB = world.velocities[b];
        Vec3 wB = world.angularVelocities[b];

        do {
            Contact& contact = world.contacts[k];
            const SolverContact& sc = world.solverContacts[k];

            Vec3 rel = (vB + cross(wB, contact.rb)) - (vA + cross(wA, contact.ra));
            const float normalVelocity = dot(rel, contact.normal);
            const float prevN = contact.impN;
            float totalN = prevN + (contact.velocityBias - normalVelocity) * contact.massN;
            if (totalN < 0.0f) {
                totalN = 0.0f;
            }
            const float lambdaN = totalN - prevN;
            contact.impN = totalN;

            const Vec3 impN = contact.normal * lambdaN;
            vA -= impN * sc.invMassA;
            vB += impN * sc.invMassB;
            wA -= sc.angNA * lambdaN;
            wB += sc.angNB * lambdaN;

            const float maxFriction = contact.friction * totalN;

            rel = (vB + cross(wB, contact.rb)) - (vA + cross(wA, contact.ra));
            const float t1Vel = dot(rel, contact.t1);
            const float prevT1 = contact.impT1;
            const float totalT1 = clampf(prevT1 - t1Vel * contact.massT1, -maxFriction, maxFriction);
            const float lambdaT1 = totalT1 - prevT1;
            contact.impT1 = totalT1;

            const Vec3 impT1 = contact.t1 * lambdaT1;
            vA -= impT1 * sc.invMassA;
            vB += impT1 * sc.invMassB;
            wA -= sc.angT1A * lambdaT1;
            wB += sc.angT1B * lambdaT1;

            rel = (vB + cross(wB, contact.rb)) - (vA + cross(wA, contact.ra));
            const float t2Vel = dot(rel, contact.t2);
            const float prevT2 = contact.impT2;
            const float totalT2 = clampf(prevT2 - t2Vel * contact.massT2, -maxFriction, maxFriction);
            const float lambdaT2 = totalT2 - prevT2;
            contact.impT2 = totalT2;

            const Vec3 impT2 = contact.t2 * lambdaT2;
            vA -= impT2 * sc.invMassA;
            vB += impT2 * sc.invMassB;
            wA -= sc.angT2A * lambdaT2;
            wB += sc.angT2B * lambdaT2;

            ++k;
        } while (k < endIdx && world.contacts[k].sensor == 0 && world.contacts[k].a == a && world.contacts[k].b == b);

        world.velocities[a] = vA;
        world.angularVelocities[a] = wA;
        world.velocities[b] = vB;
        world.angularVelocities[b] = wB;
    }
}

AXRONE_PHYSICS_INLINE void packSolverBatch4Lane(const World& world, int32_t k, int32_t lane, SolverBatch4& out) noexcept {
    const Contact& c = world.contacts[k];
    const SolverContact& sc = world.solverContacts[k];
    out.bodyA[lane] = c.a;
    out.bodyB[lane] = c.b;
    out.contactIdx[lane] = k;
    out.nX[lane] = c.normal.x; out.nY[lane] = c.normal.y; out.nZ[lane] = c.normal.z;
    out.t1X[lane] = c.t1.x; out.t1Y[lane] = c.t1.y; out.t1Z[lane] = c.t1.z;
    out.t2X[lane] = c.t2.x; out.t2Y[lane] = c.t2.y; out.t2Z[lane] = c.t2.z;
    out.raX[lane] = c.ra.x; out.raY[lane] = c.ra.y; out.raZ[lane] = c.ra.z;
    out.rbX[lane] = c.rb.x; out.rbY[lane] = c.rb.y; out.rbZ[lane] = c.rb.z;
    out.angNAx[lane] = sc.angNA.x; out.angNAy[lane] = sc.angNA.y; out.angNAz[lane] = sc.angNA.z;
    out.angNBx[lane] = sc.angNB.x; out.angNBy[lane] = sc.angNB.y; out.angNBz[lane] = sc.angNB.z;
    out.angT1Ax[lane] = sc.angT1A.x; out.angT1Ay[lane] = sc.angT1A.y; out.angT1Az[lane] = sc.angT1A.z;
    out.angT1Bx[lane] = sc.angT1B.x; out.angT1By[lane] = sc.angT1B.y; out.angT1Bz[lane] = sc.angT1B.z;
    out.angT2Ax[lane] = sc.angT2A.x; out.angT2Ay[lane] = sc.angT2A.y; out.angT2Az[lane] = sc.angT2A.z;
    out.angT2Bx[lane] = sc.angT2B.x; out.angT2By[lane] = sc.angT2B.y; out.angT2Bz[lane] = sc.angT2B.z;
    out.invMassA[lane] = sc.invMassA;
    out.invMassB[lane] = sc.invMassB;
    out.massN[lane] = c.massN;
    out.massT1[lane] = c.massT1;
    out.massT2[lane] = c.massT2;
    out.friction[lane] = c.friction;
    out.velocityBias[lane] = c.velocityBias;
    out.impN[lane] = c.impN;
    out.impT1[lane] = c.impT1;
    out.impT2[lane] = c.impT2;
}

AXRONE_PHYSICS_INLINE void clearSolverBatch4Lane(SolverBatch4& out, int32_t lane) noexcept {
    out.bodyA[lane] = 0;
    out.bodyB[lane] = 0;
    out.contactIdx[lane] = -1;
    out.nX[lane] = 0.0f; out.nY[lane] = 0.0f; out.nZ[lane] = 0.0f;
    out.t1X[lane] = 0.0f; out.t1Y[lane] = 0.0f; out.t1Z[lane] = 0.0f;
    out.t2X[lane] = 0.0f; out.t2Y[lane] = 0.0f; out.t2Z[lane] = 0.0f;
    out.raX[lane] = 0.0f; out.raY[lane] = 0.0f; out.raZ[lane] = 0.0f;
    out.rbX[lane] = 0.0f; out.rbY[lane] = 0.0f; out.rbZ[lane] = 0.0f;
    out.angNAx[lane] = 0.0f; out.angNAy[lane] = 0.0f; out.angNAz[lane] = 0.0f;
    out.angNBx[lane] = 0.0f; out.angNBy[lane] = 0.0f; out.angNBz[lane] = 0.0f;
    out.angT1Ax[lane] = 0.0f; out.angT1Ay[lane] = 0.0f; out.angT1Az[lane] = 0.0f;
    out.angT1Bx[lane] = 0.0f; out.angT1By[lane] = 0.0f; out.angT1Bz[lane] = 0.0f;
    out.angT2Ax[lane] = 0.0f; out.angT2Ay[lane] = 0.0f; out.angT2Az[lane] = 0.0f;
    out.angT2Bx[lane] = 0.0f; out.angT2By[lane] = 0.0f; out.angT2Bz[lane] = 0.0f;
    out.invMassA[lane] = 0.0f;
    out.invMassB[lane] = 0.0f;
    out.massN[lane] = 0.0f;
    out.massT1[lane] = 0.0f;
    out.massT2[lane] = 0.0f;
    out.friction[lane] = 0.0f;
    out.velocityBias[lane] = 0.0f;
    out.impN[lane] = 0.0f;
    out.impT1[lane] = 0.0f;
    out.impT2[lane] = 0.0f;
}

AXRONE_PHYSICS_INLINE void solveBatch4Velocity(World& world, SolverBatch4& b) noexcept {
    using simd::Float4;
    const int32_t a0 = b.bodyA[0], a1 = b.bodyA[1], a2 = b.bodyA[2], a3 = b.bodyA[3];
    const int32_t b0 = b.bodyB[0], b1 = b.bodyB[1], b2 = b.bodyB[2], b3 = b.bodyB[3];

    const Vec3 va0 = world.velocities[a0], va1 = world.velocities[a1], va2 = world.velocities[a2], va3 = world.velocities[a3];
    const Vec3 wa0 = world.angularVelocities[a0], wa1 = world.angularVelocities[a1], wa2 = world.angularVelocities[a2], wa3 = world.angularVelocities[a3];
    const Vec3 vb0 = world.velocities[b0], vb1 = world.velocities[b1], vb2 = world.velocities[b2], vb3 = world.velocities[b3];
    const Vec3 wb0 = world.angularVelocities[b0], wb1 = world.angularVelocities[b1], wb2 = world.angularVelocities[b2], wb3 = world.angularVelocities[b3];

    Float4 vAx = Float4::make(va0.x, va1.x, va2.x, va3.x);
    Float4 vAy = Float4::make(va0.y, va1.y, va2.y, va3.y);
    Float4 vAz = Float4::make(va0.z, va1.z, va2.z, va3.z);
    Float4 wAx = Float4::make(wa0.x, wa1.x, wa2.x, wa3.x);
    Float4 wAy = Float4::make(wa0.y, wa1.y, wa2.y, wa3.y);
    Float4 wAz = Float4::make(wa0.z, wa1.z, wa2.z, wa3.z);

    Float4 vBx = Float4::make(vb0.x, vb1.x, vb2.x, vb3.x);
    Float4 vBy = Float4::make(vb0.y, vb1.y, vb2.y, vb3.y);
    Float4 vBz = Float4::make(vb0.z, vb1.z, vb2.z, vb3.z);
    Float4 wBx = Float4::make(wb0.x, wb1.x, wb2.x, wb3.x);
    Float4 wBy = Float4::make(wb0.y, wb1.y, wb2.y, wb3.y);
    Float4 wBz = Float4::make(wb0.z, wb1.z, wb2.z, wb3.z);

    const Float4 raX = Float4::load(b.raX), raY = Float4::load(b.raY), raZ = Float4::load(b.raZ);
    const Float4 rbX = Float4::load(b.rbX), rbY = Float4::load(b.rbY), rbZ = Float4::load(b.rbZ);
    const Float4 nX = Float4::load(b.nX), nY = Float4::load(b.nY), nZ = Float4::load(b.nZ);
    const Float4 invMA = Float4::load(b.invMassA), invMB = Float4::load(b.invMassB);

    // Normal impulse
    {
        const Float4 relX = (vBx + (wBy * rbZ - wBz * rbY)) - (vAx + (wAy * raZ - wAz * raY));
        const Float4 relY = (vBy + (wBz * rbX - wBx * rbZ)) - (vAy + (wAz * raX - wAx * raZ));
        const Float4 relZ = (vBz + (wBx * rbY - wBy * rbX)) - (vAz + (wAx * raY - wAy * raX));
        const Float4 normalVel = Float4::fmadd(relZ, nZ, Float4::fmadd(relY, nY, relX * nX));
        const Float4 prevN = Float4::load(b.impN);
        const Float4 totalN = Float4::max(Float4::splat(0.0f), Float4::fmadd(Float4::load(b.velocityBias) - normalVel, Float4::load(b.massN), prevN));
        const Float4 lambdaN = totalN - prevN;
        totalN.store(b.impN);

        const Float4 impA = lambdaN * invMA;
        const Float4 impB = lambdaN * invMB;
        vAx = vAx - nX * impA; vAy = vAy - nY * impA; vAz = vAz - nZ * impA;
        vBx = Float4::fmadd(nX, impB, vBx); vBy = Float4::fmadd(nY, impB, vBy); vBz = Float4::fmadd(nZ, impB, vBz);
        wAx = wAx - Float4::load(b.angNAx) * lambdaN; wAy = wAy - Float4::load(b.angNAy) * lambdaN; wAz = wAz - Float4::load(b.angNAz) * lambdaN;
        wBx = Float4::fmadd(Float4::load(b.angNBx), lambdaN, wBx); wBy = Float4::fmadd(Float4::load(b.angNBy), lambdaN, wBy); wBz = Float4::fmadd(Float4::load(b.angNBz), lambdaN, wBz);

        const Float4 maxFriction = Float4::load(b.friction) * totalN;
        const Float4 negMaxFriction = Float4::splat(0.0f) - maxFriction;

        // Tangent 1 impulse
        {
            const Float4 t1X = Float4::load(b.t1X), t1Y = Float4::load(b.t1Y), t1Z = Float4::load(b.t1Z);
            const Float4 rX1 = (vBx + (wBy * rbZ - wBz * rbY)) - (vAx + (wAy * raZ - wAz * raY));
            const Float4 rY1 = (vBy + (wBz * rbX - wBx * rbZ)) - (vAy + (wAz * raX - wAx * raZ));
            const Float4 rZ1 = (vBz + (wBx * rbY - wBy * rbX)) - (vAz + (wAx * raY - wAy * raX));
            const Float4 t1Vel = rX1 * t1X + rY1 * t1Y + rZ1 * t1Z;
            const Float4 prevT1 = Float4::load(b.impT1);
            const Float4 totalT1 = Float4::min(maxFriction, Float4::max(negMaxFriction, prevT1 - t1Vel * Float4::load(b.massT1)));
            const Float4 lambdaT1 = totalT1 - prevT1;
            totalT1.store(b.impT1);

            const Float4 impT1A = lambdaT1 * invMA;
            const Float4 impT1B = lambdaT1 * invMB;
            vAx = vAx - t1X * impT1A; vAy = vAy - t1Y * impT1A; vAz = vAz - t1Z * impT1A;
            vBx = vBx + t1X * impT1B; vBy = vBy + t1Y * impT1B; vBz = vBz + t1Z * impT1B;
            wAx = wAx - Float4::load(b.angT1Ax) * lambdaT1; wAy = wAy - Float4::load(b.angT1Ay) * lambdaT1; wAz = wAz - Float4::load(b.angT1Az) * lambdaT1;
            wBx = wBx + Float4::load(b.angT1Bx) * lambdaT1; wBy = wBy + Float4::load(b.angT1By) * lambdaT1; wBz = wBz + Float4::load(b.angT1Bz) * lambdaT1;
        }

        // Tangent 2 impulse
        {
            const Float4 t2X = Float4::load(b.t2X), t2Y = Float4::load(b.t2Y), t2Z = Float4::load(b.t2Z);
            const Float4 rX2 = (vBx + (wBy * rbZ - wBz * rbY)) - (vAx + (wAy * raZ - wAz * raY));
            const Float4 rY2 = (vBy + (wBz * rbX - wBx * rbZ)) - (vAy + (wAz * raX - wAx * raZ));
            const Float4 rZ2 = (vBz + (wBx * rbY - wBy * rbX)) - (vAz + (wAx * raY - wAy * raX));
            const Float4 t2Vel = rX2 * t2X + rY2 * t2Y + rZ2 * t2Z;
            const Float4 prevT2 = Float4::load(b.impT2);
            const Float4 totalT2 = Float4::min(maxFriction, Float4::max(negMaxFriction, prevT2 - t2Vel * Float4::load(b.massT2)));
            const Float4 lambdaT2 = totalT2 - prevT2;
            totalT2.store(b.impT2);

            const Float4 impT2A = lambdaT2 * invMA;
            const Float4 impT2B = lambdaT2 * invMB;
            vAx = vAx - t2X * impT2A; vAy = vAy - t2Y * impT2A; vAz = vAz - t2Z * impT2A;
            vBx = vBx + t2X * impT2B; vBy = vBy + t2Y * impT2B; vBz = vBz + t2Z * impT2B;
            wAx = wAx - Float4::load(b.angT2Ax) * lambdaT2; wAy = wAy - Float4::load(b.angT2Ay) * lambdaT2; wAz = wAz - Float4::load(b.angT2Az) * lambdaT2;
            wBx = wBx + Float4::load(b.angT2Bx) * lambdaT2; wBy = wBy + Float4::load(b.angT2By) * lambdaT2; wBz = wBz + Float4::load(b.angT2Bz) * lambdaT2;
        }
    }

    alignas(16) float outVAx[4], outVAy[4], outVAz[4], outWAx[4], outWAy[4], outWAz[4];
    alignas(16) float outVBx[4], outVBy[4], outVBz[4], outWBx[4], outWBy[4], outWBz[4];
    vAx.store(outVAx); vAy.store(outVAy); vAz.store(outVAz);
    wAx.store(outWAx); wAy.store(outWAy); wAz.store(outWAz);
    vBx.store(outVBx); vBy.store(outVBy); vBz.store(outVBz);
    wBx.store(outWBx); wBy.store(outWBy); wBz.store(outWBz);

    for (int32_t lane = 0; lane < 4; ++lane) {
        if (b.contactIdx[lane] < 0) {
            break;
        }
        if (b.invMassA[lane] > 0.0f) {
            const int32_t bodyId = b.bodyA[lane];
            world.velocities[bodyId] = Vec3(outVAx[lane], outVAy[lane], outVAz[lane]);
            world.angularVelocities[bodyId] = Vec3(outWAx[lane], outWAy[lane], outWAz[lane]);
        }
        if (b.invMassB[lane] > 0.0f) {
            const int32_t bodyId = b.bodyB[lane];
            world.velocities[bodyId] = Vec3(outVBx[lane], outVBy[lane], outVBz[lane]);
            world.angularVelocities[bodyId] = Vec3(outWBx[lane], outWBy[lane], outWBz[lane]);
        }
    }
}

void flushBatch4Impulses(World& world, const SolverBatch4& b) noexcept {
    for (int32_t lane = 0; lane < 4; ++lane) {
        const int32_t idx = b.contactIdx[lane];
        if (idx < 0) {
            break;
        }
        Contact& c = world.contacts[idx];
        c.impN = b.impN[lane];
        c.impT1 = b.impT1[lane];
        c.impT2 = b.impT2[lane];
    }
}

struct ColorBatchBuildResult {
    int32_t batchStart;
    int32_t batchEnd;
    int32_t overflowStart;
    int32_t overflowEnd;
};

// Graph-colors independent contacts into 32 conflict-free buckets and packs them into 4-wide SIMD batches.
ColorBatchBuildResult buildColorBatches(
    World& world,
    const int32_t* contactIndices,
    int32_t count,
    int32_t batchCursor,
    int32_t overflowCursor) noexcept {
    constexpr int32_t kNumColors = 32;
    int32_t colorCounts[kNumColors] = {};

    int32_t* assignedColor = world.islandItem;
    for (int32_t i = 0; i < count; ++i) {
        const int32_t k = contactIndices != nullptr ? contactIndices[i] : i;
        const Contact& c = world.contacts[k];
        if (c.sensor != 0) {
            assignedColor[i] = -2;
            continue;
        }
        const SolverContact& sc = world.solverContacts[k];
        const uint32_t maskA = sc.invMassA > 0.0f ? world.bodyColorMask[c.a] : 0u;
        const uint32_t maskB = sc.invMassB > 0.0f ? world.bodyColorMask[c.b] : 0u;
        const uint32_t freeMask = ~(maskA | maskB);
        if (freeMask != 0u) {
            const int32_t color = static_cast<int32_t>(__builtin_ctz(freeMask));
            if (sc.invMassA > 0.0f) {
                world.bodyColorMask[c.a] |= (1u << color);
            }
            if (sc.invMassB > 0.0f) {
                world.bodyColorMask[c.b] |= (1u << color);
            }
            assignedColor[i] = color;
            colorCounts[color]++;
        } else {
            assignedColor[i] = -1;
        }
    }

    int32_t colorBatchIdx[kNumColors];
    int32_t colorLane[kNumColors] = {};
    int32_t bWrite = batchCursor;
    for (int32_t c = 0; c < kNumColors; ++c) {
        colorBatchIdx[c] = bWrite;
        const int32_t batchesForColor = (colorCounts[c] + 3) >> 2;
        if (bWrite + batchesForColor <= world.solverBatchCapacity) {
            bWrite += batchesForColor;
        } else {
            colorBatchIdx[c] = -1;
        }
    }

    int32_t ovWrite = overflowCursor;
    for (int32_t i = 0; i < count; ++i) {
        const int32_t k = contactIndices != nullptr ? contactIndices[i] : i;
        const int32_t color = assignedColor[i];
        if (color >= 0) {
            const int32_t baseBatch = colorBatchIdx[color];
            if (baseBatch >= 0) {
                const int32_t laneCount = colorLane[color];
                const int32_t bIdx = baseBatch + (laneCount >> 2);
                const int32_t lane = laneCount & 3;
                packSolverBatch4Lane(world, k, lane, world.solverBatches[bIdx]);
                colorLane[color] = laneCount + 1;
            } else {
                world.solverBatchOverflow[ovWrite++] = k;
            }
        } else if (color == -1) {
            world.solverBatchOverflow[ovWrite++] = k;
        }
    }

    for (int32_t c = 0; c < kNumColors; ++c) {
        const int32_t baseBatch = colorBatchIdx[c];
        const int32_t totalInColor = colorLane[c];
        const int32_t rem = totalInColor & 3;
        if (baseBatch >= 0 && rem != 0) {
            SolverBatch4& lastBatch = world.solverBatches[baseBatch + (totalInColor >> 2)];
            for (int32_t lane = rem; lane < 4; ++lane) {
                clearSolverBatch4Lane(lastBatch, lane);
            }
        }
    }

    return { batchCursor, bWrite, overflowCursor, ovWrite };
}

int32_t findRoot(int32_t* parent, int32_t x) noexcept {
    while (parent[x] != x) {
        parent[x] = parent[parent[x]];
        x = parent[x];
    }
    return x;
}

void unionBodies(int32_t* parent, int32_t a, int32_t b) noexcept {
    const int32_t ra = findRoot(parent, a);
    const int32_t rb = findRoot(parent, b);
    if (ra != rb) {
        parent[rb] = ra;
    }
}

AXRONE_PHYSICS_INLINE void solveIslandVelocity(World& world, int32_t isl, int32_t iterations) noexcept {
    const int32_t bStart = world.islandBatchStart[isl];
    const int32_t bEnd = world.islandBatchEnd[isl];
    if (bStart >= 0) {
        const int32_t oStart = world.islandOverflowStart[isl];
        const int32_t oEnd = world.islandOverflowEnd[isl];
        const int32_t start = world.islandOffsets[isl];
        const int32_t end = world.islandOffsets[isl + 1];
        for (int32_t iter = 0; iter < iterations; ++iter) {
            for (int32_t bIdx = bStart; bIdx < bEnd; ++bIdx) {
                solveBatch4Velocity(world, world.solverBatches[bIdx]);
            }
            for (int32_t oIdx = oStart; oIdx < oEnd; ++oIdx) {
                solveSingleContactVelocity(world, world.solverBatchOverflow[oIdx]);
            }
            for (int32_t idx = start; idx < end; ++idx) {
                const int32_t item = world.islandOrdered[idx];
                if (item < 0) {
                    solveSingleConstraintVelocity(world, -(item + 1));
                }
            }
        }
        for (int32_t bIdx = bStart; bIdx < bEnd; ++bIdx) {
            flushBatch4Impulses(world, world.solverBatches[bIdx]);
        }
        return;
    }

    const int32_t start = world.islandOffsets[isl];
    const int32_t end = world.islandOffsets[isl + 1];
    for (int32_t iter = 0; iter < iterations; ++iter) {
        for (int32_t idx = start; idx < end; ++idx) {
            const int32_t item = world.islandOrdered[idx];
            if (item >= 0) {
                solveSingleContactVelocity(world, item);
            } else {
                solveSingleConstraintVelocity(world, -(item + 1));
            }
        }
    }
}

#if !defined(__wasm__) || defined(__wasm_atomics__)
struct IslandJobContext {
    World* world;
    int32_t islandCount;
    int32_t iterations;
#if defined(__wasm_atomics__)
    int32_t nextIsland{ 0 };
#else
    std::atomic<int32_t> nextIsland{ 0 };
#endif
};

void islandVelocityWorker(void* rawCtx, int32_t, int32_t) noexcept {
    auto* ctx = static_cast<IslandJobContext*>(rawCtx);
    World& world = *ctx->world;
    const int32_t islandCount = ctx->islandCount;
    const int32_t iterations = ctx->iterations;

    while (true) {
#if defined(__wasm_atomics__)
        const int32_t isl = __atomic_fetch_add(&ctx->nextIsland, 1, __ATOMIC_RELAXED);
#else
        const int32_t isl = ctx->nextIsland.fetch_add(1, std::memory_order_relaxed);
#endif
        if (isl >= islandCount) {
            break;
        }
        solveIslandVelocity(world, isl, iterations);
    }
}
#endif

void solveVelocities(World& world, int32_t iterations) {
    const int32_t count = world.contactCount;
    const bool hasConstraints = world.constraintCount > 0;
    world.lastIslandCount = 0;
    if (iterations <= 0) {
        return;
    }

    const int32_t totalWork = count + world.constraintCount;
    if (totalWork >= 1024) {
        const int32_t nBodies = world.highWater;
        int32_t* parent = world.islandParent;
        int32_t* rootToId = world.islandRootToId;
        for (int32_t i = 0; i < nBodies; ++i) {
            parent[i] = i;
            rootToId[i] = -1;
            world.bodyColorMask[i] = 0u;
        }
        for (int32_t k = 0; k < count; ++k) {
            const SolverContact& sc = world.solverContacts[k];
            if (sc.invMassA > 0.0f && sc.invMassB > 0.0f) {
                unionBodies(parent, world.contacts[k].a, world.contacts[k].b);
            }
        }
        if (hasConstraints) {
            for (int32_t slot = 0; slot < world.maxConstraints; ++slot) {
                const Constraint& c = world.constraints[slot];
                if (c.kind == kConstraintFree || c.kind == kConstraintSpring || c.enabled == 0) {
                    continue;
                }
                if (world.bodies[c.bodyA].invMass > 0.0f && world.bodies[c.bodyB].invMass > 0.0f) {
                    unionBodies(parent, c.bodyA, c.bodyB);
                }
            }
        }

        int32_t islandCount = 0;
        for (int32_t k = 0; k < count; ++k) {
            const Contact& c = world.contacts[k];
            const SolverContact& sc = world.solverContacts[k];
            const int32_t rep = sc.invMassA > 0.0f ? c.a : c.b;
            const int32_t root = findRoot(parent, rep);
            int32_t isl = rootToId[root];
            if (isl < 0) {
                isl = islandCount++;
                rootToId[root] = isl;
                world.islandOffsets[isl] = 0;
            }
            world.islandItem[k] = isl;
            world.islandOffsets[isl]++;
        }

        int32_t activeItems = count;
        if (hasConstraints) {
            for (int32_t slot = 0; slot < world.maxConstraints; ++slot) {
                const Constraint& c = world.constraints[slot];
                if (c.kind == kConstraintFree || c.kind == kConstraintSpring || c.enabled == 0) {
                    continue;
                }
                const int32_t rep = world.bodies[c.bodyA].invMass > 0.0f ? c.bodyA : c.bodyB;
                const int32_t root = findRoot(parent, rep);
                int32_t isl = rootToId[root];
                if (isl < 0) {
                    isl = islandCount++;
                    rootToId[root] = isl;
                    world.islandOffsets[isl] = 0;
                }
                world.islandItem[activeItems++] = isl;
                world.islandOffsets[isl]++;
            }
        }

        if (islandCount >= 2) {
            int32_t running = 0;
            for (int32_t isl = 0; isl < islandCount; ++isl) {
                const int32_t len = world.islandOffsets[isl];
                world.islandOffsets[isl] = running;
                world.islandCursor[isl] = running;
                running += len;
            }
            world.islandOffsets[islandCount] = running;

            for (int32_t k = 0; k < count; ++k) {
                const int32_t isl = world.islandItem[k];
                world.islandOrdered[world.islandCursor[isl]++] = k;
            }
            if (hasConstraints) {
                int32_t itemIdx = count;
                for (int32_t slot = 0; slot < world.maxConstraints; ++slot) {
                    const Constraint& c = world.constraints[slot];
                    if (c.kind == kConstraintFree || c.kind == kConstraintSpring || c.enabled == 0) {
                        continue;
                    }
                    const int32_t isl = world.islandItem[itemIdx++];
                    world.islandOrdered[world.islandCursor[isl]++] = -(slot + 1);
                }
            }

            int32_t batchCursor = 0;
            int32_t overflowCursor = 0;
            for (int32_t isl = 0; isl < islandCount; ++isl) {
                const int32_t start = world.islandOffsets[isl];
                const int32_t end = world.islandOffsets[isl + 1];
                int32_t islContacts = 0;
                for (int32_t idx = start; idx < end; ++idx) {
                    if (world.islandOrdered[idx] >= 0) {
                        ++islContacts;
                    }
                }
                if (islContacts >= 16 && batchCursor < world.solverBatchCapacity) {
                    int32_t cWrite = 0;
                    for (int32_t idx = start; idx < end; ++idx) {
                        const int32_t item = world.islandOrdered[idx];
                        if (item >= 0) {
                            world.islandCursor[cWrite++] = item;
                        }
                    }
                    const ColorBatchBuildResult res = buildColorBatches(
                        world, world.islandCursor, islContacts, batchCursor, overflowCursor);
                    world.islandBatchStart[isl] = res.batchStart;
                    world.islandBatchEnd[isl] = res.batchEnd;
                    world.islandOverflowStart[isl] = res.overflowStart;
                    world.islandOverflowEnd[isl] = res.overflowEnd;
                    batchCursor = res.batchEnd;
                    overflowCursor = res.overflowEnd;
                } else {
                    world.islandBatchStart[isl] = -1;
                    world.islandBatchEnd[isl] = -1;
                    world.islandOverflowStart[isl] = 0;
                    world.islandOverflowEnd[isl] = 0;
                }
            }

            world.lastIslandCount = islandCount;
#if !defined(__wasm__) || defined(__wasm_atomics__)
            if (world.jobSystem != nullptr && world.jobSystem->workerCount > 1) {
                IslandJobContext ctx{ &world, islandCount, iterations };
                world.jobSystem->dispatch(&islandVelocityWorker, &ctx);
                return;
            }
#endif
            for (int32_t isl = 0; isl < islandCount; ++isl) {
                solveIslandVelocity(world, isl, iterations);
            }
            return;
        }
    }

    if (count >= 32) {
        const int32_t nBodies = world.highWater;
        for (int32_t i = 0; i < nBodies; ++i) {
            world.bodyColorMask[i] = 0u;
        }
        const ColorBatchBuildResult res = buildColorBatches(world, nullptr, count, 0, 0);
        for (int32_t iteration = 0; iteration < iterations; ++iteration) {
            for (int32_t bIdx = res.batchStart; bIdx < res.batchEnd; ++bIdx) {
                solveBatch4Velocity(world, world.solverBatches[bIdx]);
            }
            for (int32_t oIdx = res.overflowStart; oIdx < res.overflowEnd; ++oIdx) {
                solveSingleContactVelocity(world, world.solverBatchOverflow[oIdx]);
            }
            if (hasConstraints) {
                solveConstraintVelocityPass(world);
            }
        }
        for (int32_t bIdx = res.batchStart; bIdx < res.batchEnd; ++bIdx) {
            flushBatch4Impulses(world, world.solverBatches[bIdx]);
        }
        return;
    }

    for (int32_t iteration = 0; iteration < iterations; ++iteration) {
        solveContiguousContactsVelocity(world, 0, count);
        if (hasConstraints) {
            solveConstraintVelocityPass(world);
        }
    }
}

AXRONE_PHYSICS_INLINE void solveSingleContactPosition(World& world, int32_t k) noexcept {
    const Contact& contact = world.contacts[k];
    if (contact.sensor != 0) {
        return;
    }
    const int32_t a = contact.a;
    const int32_t b = contact.b;

    Vec3 normal = contact.normal;
    if (contact.normalMode == 1) {
        normal = world.bodies[a].rotation.transform(contact.localNormal);
    } else if (contact.normalMode == 2) {
        normal = -world.bodies[b].rotation.transform(contact.localNormal);
    }

    const Vec3 ra = world.bodies[a].rotation.transform(contact.localA);
    const Vec3 rb = world.bodies[b].rotation.transform(contact.localB);

    const Vec3 qa = transformPosition(world.transforms[a]) + ra;
    const Vec3 qb = transformPosition(world.transforms[b]) + rb;

    const float separation = dot(qb - qa, normal);
    float correction = -separation - kPositionSlop;
    if (correction <= 0.0f) {
        return;
    }
    if (correction > kMaxPositionCorrection) {
        correction = kMaxPositionCorrection;
    }

    const Body& bodyA = world.bodies[a];
    const Body& bodyB = world.bodies[b];
    const bool angActiveA = hasAngularInertia(bodyA);
    const bool angActiveB = hasAngularInertia(bodyB);

    float effectiveMass = bodyA.invMass + bodyB.invMass;
    if (angActiveA) {
        effectiveMass += angularTerm(world, a, ra, normal);
    }
    if (angActiveB) {
        effectiveMass += angularTerm(world, b, rb, normal);
    }
    if (effectiveMass <= kEps) {
        return;
    }

    const float lambda = kPositionPercent * correction / effectiveMass;
    const Vec3 impulse = normal * lambda;
    if (bodyA.invMass != 0.0f || angActiveA) {
        applyPositionImpulse(world, a, -impulse, ra);
    }
    if (bodyB.invMass != 0.0f || angActiveB) {
        applyPositionImpulse(world, b, impulse, rb);
    }
}

#if !defined(__wasm__) || defined(__wasm_atomics__)
void islandPositionWorker(void* rawCtx, int32_t, int32_t) noexcept {
    auto* ctx = static_cast<IslandJobContext*>(rawCtx);
    World& world = *ctx->world;
    const int32_t islandCount = ctx->islandCount;
    const int32_t iterations = ctx->iterations;

    while (true) {
#if defined(__wasm_atomics__)
        const int32_t isl = __atomic_fetch_add(&ctx->nextIsland, 1, __ATOMIC_RELAXED);
#else
        const int32_t isl = ctx->nextIsland.fetch_add(1, std::memory_order_relaxed);
#endif
        if (isl >= islandCount) {
            break;
        }
        const int32_t start = world.islandOffsets[isl];
        const int32_t end = world.islandOffsets[isl + 1];
        for (int32_t iter = 0; iter < iterations; ++iter) {
            for (int32_t idx = start; idx < end; ++idx) {
                const int32_t item = world.islandOrdered[idx];
                if (item >= 0) {
                    solveSingleContactPosition(world, item);
                } else {
                    solveSingleConstraintPosition(world, -(item + 1));
                }
            }
        }
    }
}
#endif

void solvePositions(World& world, int32_t iterations) {
#if !defined(__wasm__) || defined(__wasm_atomics__)
    if (world.lastIslandCount >= 2 &&
        world.jobSystem != nullptr && world.jobSystem->workerCount > 1 && iterations > 0) {
        IslandJobContext ctx{ &world, world.lastIslandCount, iterations };
        world.jobSystem->dispatch(&islandPositionWorker, &ctx);
        return;
    }
#endif

    for (int32_t iteration = 0; iteration < iterations; ++iteration) {
        for (int32_t k = 0; k < world.contactCount; ++k) {
            solveSingleContactPosition(world, k);
        }
        if (world.constraintCount > 0) {
            solveConstraintPositionPass(world);
        }
    }
}

void writePackedContacts(World& world) {
    for (int32_t k = 0; k < world.contactCount; ++k) {
        const Contact& contact = world.contacts[k];
        PackedContact& packed = world.packedContacts[k];
        packed.a = contact.a;
        packed.b = contact.b;
        packed.nx = contact.normal.x;
        packed.ny = contact.normal.y;
        packed.nz = contact.normal.z;
        packed.pen = contact.pen;
    }
}

}
