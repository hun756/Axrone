#include "axrone/physics_api.h"

#include "core/query.h"
#include "core/world.h"
#include "platform/job_system.h"
#include "runtime/arena.h"

#if !defined(__wasm__)
#include <vector>
#endif

struct AxWorld {
#if !defined(__wasm__)
    std::vector<unsigned char> backing;
    axrone::physics::JobSystem jobs;
#endif
    axrone::physics::Arena arena;
    axrone::physics::World world;
};

#if !defined(__wasm__)

extern "C" {

AxWorld* ax_world_create(const AxWorldConfig* config) {
    if (config == nullptr || config->maxBodies <= 0 || config->maxContacts <= 0) {
        return nullptr;
    }

    const size_t arenaBytes = config->arenaBytes > 0
        ? static_cast<size_t>(config->arenaBytes)
        : (64u * 1024u * 1024u);

    auto* handle = new AxWorld();
    handle->backing.resize(arenaBytes);
    handle->arena.init(handle->backing.data(), static_cast<int32_t>(arenaBytes));

    if (!handle->world.init(
            handle->arena,
            config->maxBodies,
            config->maxContacts,
            axrone::physics::Vec3(config->gravityX, config->gravityY, config->gravityZ))) {
        delete handle;
        return nullptr;
    }

    handle->world.setAllowSleep(config->allowSleep ? 1 : 0);
    if (config->workerThreads != 1) {
        handle->jobs.init(config->workerThreads);
        handle->world.jobSystem = &handle->jobs;
    }
    return handle;
}

void ax_world_destroy(AxWorld* world) {
    delete world;
}

int32_t ax_world_step(AxWorld* world, float dt, int32_t velocityIterations, int32_t positionIterations) {
    return world ? world->world.step(dt, velocityIterations, positionIterations) : -1;
}

int32_t ax_world_set_gravity(AxWorld* world, float gx, float gy, float gz) {
    return world ? world->world.setGravity(gx, gy, gz) : -1;
}

int32_t ax_world_set_allow_sleep(AxWorld* world, int32_t allowSleep) {
    return world ? world->world.setAllowSleep(allowSleep) : -1;
}

int32_t ax_world_body_count(const AxWorld* world) {
    return world ? world->world.bodyCount() : 0;
}

int32_t ax_world_contact_count(const AxWorld* world) {
    return world ? world->world.getContactCount() : 0;
}

uint64_t ax_world_fingerprint(const AxWorld* world) {
    return world ? world->world.fingerprint() : 0u;
}

int32_t ax_body_create(AxWorld* world, int32_t type, float px, float py, float pz, float qx, float qy, float qz, float qw) {
    return world ? world->world.createBody(type, px, py, pz, qx, qy, qz, qw) : -1;
}

int32_t ax_body_destroy(AxWorld* world, int32_t bodyId) {
    return world ? world->world.destroyBody(bodyId) : -1;
}

int32_t ax_body_set_sphere(AxWorld* world, int32_t bodyId, float radius, float density) {
    return world ? world->world.setSphere(bodyId, radius, density) : -1;
}

int32_t ax_body_set_box(AxWorld* world, int32_t bodyId, float hx, float hy, float hz, float density) {
    return world ? world->world.setBox(bodyId, hx, hy, hz, density) : -1;
}

int32_t ax_body_set_transform(AxWorld* world, int32_t bodyId, float px, float py, float pz, float qx, float qy, float qz, float qw) {
    return world ? world->world.setTransform(bodyId, px, py, pz, qx, qy, qz, qw) : -1;
}

int32_t ax_body_set_velocity(AxWorld* world, int32_t bodyId, float vx, float vy, float vz) {
    return world ? world->world.setVelocity(bodyId, vx, vy, vz) : -1;
}

int32_t ax_body_set_angular_velocity(AxWorld* world, int32_t bodyId, float vx, float vy, float vz) {
    return world ? world->world.setAngularVelocity(bodyId, vx, vy, vz) : -1;
}

int32_t ax_body_set_material(AxWorld* world, int32_t bodyId, float friction, float restitution) {
    return world ? world->world.setMaterial(bodyId, friction, restitution) : -1;
}

int32_t ax_body_is_sleeping(const AxWorld* world, int32_t bodyId) {
    return world ? world->world.isSleeping(bodyId) : 0;
}

const AxTransform* ax_world_transforms(const AxWorld* world) {
    return world ? reinterpret_cast<const AxTransform*>(world->world.transforms) : nullptr;
}

const AxVec3* ax_world_velocities(const AxWorld* world) {
    return world ? reinterpret_cast<const AxVec3*>(world->world.velocities) : nullptr;
}

const AxVec3* ax_world_angular_velocities(const AxWorld* world) {
    return world ? reinterpret_cast<const AxVec3*>(world->world.angularVelocities) : nullptr;
}

int32_t ax_raycast_closest(
    const AxWorld* world,
    float ox, float oy, float oz,
    float dx, float dy, float dz,
    float maxDistance,
    AxRayHit* outHit) {
    if (world == nullptr || outHit == nullptr) {
        return 0;
    }
    axrone::physics::RayHit hit{};
    if (!axrone::physics::raycastClosest(
            world->world,
            axrone::physics::Vec3(ox, oy, oz),
            axrone::physics::Vec3(dx, dy, dz),
            maxDistance,
            hit)) {
        return 0;
    }
    outHit->bodyId = hit.body;
    outHit->shapeId = hit.shape;
    outHit->fraction = maxDistance > 0.0f ? (hit.t / maxDistance) : 0.0f;
    outHit->distance = hit.t;
    outHit->px = hit.px;
    outHit->py = hit.py;
    outHit->pz = hit.pz;
    outHit->nx = hit.nx;
    outHit->ny = hit.ny;
    outHit->nz = hit.nz;
    return 1;
}

} // extern "C"

#endif
