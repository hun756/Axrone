#pragma once

#include <stddef.h>
#include <stdint.h>

#if defined(_WIN32) && defined(AXRONE_PHYSICS_SHARED)
    #if defined(AXRONE_PHYSICS_EXPORTS)
        #define AXRONE_API __declspec(dllexport)
    #else
        #define AXRONE_API __declspec(dllimport)
    #endif
#elif defined(__GNUC__) || defined(__clang__)
    #define AXRONE_API __attribute__((visibility("default")))
#else
    #define AXRONE_API
#endif

#ifdef __cplusplus
extern "C" {
#endif

/// <summary>Opaque multi-world handle for library consumers (C# P/Invoke, C/C++, Web/WASM).</summary>
typedef struct AxWorld AxWorld;

typedef struct AxVec3 {
    float x;
    float y;
    float z;
} AxVec3;

typedef struct AxTransform {
    float px;
    float py;
    float pz;
    float qx;
    float qy;
    float qz;
    float qw;
} AxTransform;

typedef struct AxRayHit {
    int32_t bodyId;
    int32_t shapeId;
    float fraction;
    float distance;
    float px, py, pz;
    float nx, ny, nz;
} AxRayHit;

typedef struct AxWorldConfig {
    int32_t maxBodies;
    int32_t maxContacts;
    int32_t arenaBytes;
    int32_t workerThreads; // 1 = serial, 0 = auto, >1 = explicit cap (up to 8)
    float gravityX;
    float gravityY;
    float gravityZ;
    int32_t allowSleep;
} AxWorldConfig;

AXRONE_API AxWorld* ax_world_create(const AxWorldConfig* config);
AXRONE_API void ax_world_destroy(AxWorld* world);
AXRONE_API int32_t ax_world_step(AxWorld* world, float dt, int32_t velocityIterations, int32_t positionIterations);
AXRONE_API int32_t ax_world_set_gravity(AxWorld* world, float gx, float gy, float gz);
AXRONE_API int32_t ax_world_set_allow_sleep(AxWorld* world, int32_t allowSleep);
AXRONE_API int32_t ax_world_body_count(const AxWorld* world);
AXRONE_API int32_t ax_world_contact_count(const AxWorld* world);
AXRONE_API uint64_t ax_world_fingerprint(const AxWorld* world);

AXRONE_API int32_t ax_body_create(AxWorld* world, int32_t type, float px, float py, float pz, float qx, float qy, float qz, float qw);
AXRONE_API int32_t ax_body_destroy(AxWorld* world, int32_t bodyId);
AXRONE_API int32_t ax_body_set_sphere(AxWorld* world, int32_t bodyId, float radius, float density);
AXRONE_API int32_t ax_body_set_box(AxWorld* world, int32_t bodyId, float hx, float hy, float hz, float density);
AXRONE_API int32_t ax_body_set_transform(AxWorld* world, int32_t bodyId, float px, float py, float pz, float qx, float qy, float qz, float qw);
AXRONE_API int32_t ax_body_set_velocity(AxWorld* world, int32_t bodyId, float vx, float vy, float vz);
AXRONE_API int32_t ax_body_set_angular_velocity(AxWorld* world, int32_t bodyId, float vx, float vy, float vz);
AXRONE_API int32_t ax_body_set_material(AxWorld* world, int32_t bodyId, float friction, float restitution);
AXRONE_API int32_t ax_body_is_sleeping(const AxWorld* world, int32_t bodyId);

AXRONE_API const AxTransform* ax_world_transforms(const AxWorld* world);
AXRONE_API const AxVec3* ax_world_velocities(const AxWorld* world);
AXRONE_API const AxVec3* ax_world_angular_velocities(const AxWorld* world);

AXRONE_API int32_t ax_raycast_closest(
    const AxWorld* world,
    float ox, float oy, float oz,
    float dx, float dy, float dz,
    float maxDistance,
    AxRayHit* outHit);

#ifdef __cplusplus
}
#endif
