#include "core/broadphase.h"

#include "core/bvh4.h"
#include "core/narrowphase.h"
#include "platform/job_system.h"
#include "platform/math.h"
#include "platform/simd.h"
#include "runtime/arena.h"

namespace axrone::physics {

namespace {

bool sweepLess(const World& world, int32_t left, int32_t right) {
    const float leftMin = world.sweepRecords[left].minX;
    const float rightMin = world.sweepRecords[right].minX;
    if (leftMin < rightMin) {
        return true;
    }
    if (rightMin < leftMin) {
        return false;
    }
    return left < right;
}

float selectExtent(const Vec3& half, int32_t axis) {
    if (axis == 0) {
        return half.x;
    }
    if (axis == 1) {
        return half.y;
    }
    return half.z;
}

}

void updateBoundsRange(World& world, int32_t start, int32_t end) {
    for (int32_t i = start; i < end; ++i) {
        Body& body = world.bodies[i];
        SweepRecord& record = world.sweepRecords[i];
        const int32_t slots = shapeSlots(body);
        if (body.state == kBodyFree || slots == 0) {
            body.aabb = { 0.0f, 0.0f, 0.0f, 0.0f, 0.0f, 0.0f };
            record = { 0.0f, 0.0f, 0.0f, 0.0f, 0.0f, 0.0f, 0, 0 };
            continue;
        }
        record.filter = sweepFilterCode(body.state, slots);

        const Vec3 position = transformPosition(world.transforms[i]);
        const Mat3& rotation = body.rotation;
        AABB bounds = { kBig, kBig, kBig, -kBig, -kBig, -kBig };
        bool covered = false;

        for (int32_t slot = 0; slot < slots; ++slot) {
            const Shape& shape = body.shapes[slot];
            if (!shapeValid(shape)) {
                continue;
            }

            const Vec3 center = shapeCenter(position, rotation, shape);
            float ex = 0.0f;
            float ey = 0.0f;
            float ez = 0.0f;

            if (shape.kind == kShapeSphere) {
                ex = shape.extents.x;
                ey = ex;
                ez = ex;
            } else if (shape.kind == kShapeMesh || shape.kind == kShapeHeightField) {
                const ShapeBulk* bulk = world.bulkOf(i, slot);
                if (bulk == nullptr) {
                    continue;
                }
                Mat3 worldRotation;
                shapeWorldRotation(rotation, shape, worldRotation);
                const Vec3& localMin = bulk->localMin;
                const Vec3& localMax = bulk->localMax;
                for (int32_t corner = 0; corner < 8; ++corner) {
                    const Vec3 localPoint(
                        (corner & 1) != 0 ? localMax.x : localMin.x,
                        (corner & 2) != 0 ? localMax.y : localMin.y,
                        (corner & 4) != 0 ? localMax.z : localMin.z
                    );
                    expandAabb(bounds, center + worldRotation.transform(localPoint));
                }
                covered = true;
                continue;
            } else if (shape.kind == kShapeCapsule) {
                Mat3 worldRotation;
                shapeWorldRotation(rotation, shape, worldRotation);
                const Vec3 halfAxis(worldRotation.m[1] * shape.extents.y,
                                     worldRotation.m[4] * shape.extents.y,
                                     worldRotation.m[7] * shape.extents.y);
                const float radius = shape.extents.x;
                ex = fabsf(halfAxis.x) + radius;
                ey = fabsf(halfAxis.y) + radius;
                ez = fabsf(halfAxis.z) + radius;
            } else {
                Vec3 half = shape.extents;
                if (shape.kind == kShapeCylinder || shape.kind == kShapeCone) {
                    half.z = shape.extents.x;
                }
                Mat3 worldRotation;
                shapeWorldRotation(rotation, shape, worldRotation);
                ex = fabsf(worldRotation.m[0]) * selectExtent(half, 0) +
                     fabsf(worldRotation.m[1]) * selectExtent(half, 1) +
                     fabsf(worldRotation.m[2]) * selectExtent(half, 2);
                ey = fabsf(worldRotation.m[3]) * selectExtent(half, 0) +
                     fabsf(worldRotation.m[4]) * selectExtent(half, 1) +
                     fabsf(worldRotation.m[5]) * selectExtent(half, 2);
                ez = fabsf(worldRotation.m[6]) * selectExtent(half, 0) +
                     fabsf(worldRotation.m[7]) * selectExtent(half, 1) +
                     fabsf(worldRotation.m[8]) * selectExtent(half, 2);
            }

            if (center.x - ex < bounds.minX) {
                bounds.minX = center.x - ex;
            }
            if (center.y - ey < bounds.minY) {
                bounds.minY = center.y - ey;
            }
            if (center.z - ez < bounds.minZ) {
                bounds.minZ = center.z - ez;
            }
            if (center.x + ex > bounds.maxX) {
                bounds.maxX = center.x + ex;
            }
            if (center.y + ey > bounds.maxY) {
                bounds.maxY = center.y + ey;
            }
            if (center.z + ez > bounds.maxZ) {
                bounds.maxZ = center.z + ez;
            }
            covered = true;
        }

        const AABB final = covered ? bounds : AABB{ 0.0f, 0.0f, 0.0f, 0.0f, 0.0f, 0.0f };
        body.aabb = final;
        record.minX = final.minX;
        record.minY = final.minY;
        record.minZ = final.minZ;
        record.maxX = final.maxX;
        record.maxY = final.maxY;
        record.maxZ = final.maxZ;
    }
}

#if !defined(__wasm__) || defined(__wasm_atomics__)
namespace {
void updateBoundsWorker(void* rawCtx, int32_t workerIndex, int32_t workerCount) noexcept {
    World& world = *static_cast<World*>(rawCtx);
    const int32_t n = world.highWater;
    const int32_t start = static_cast<int32_t>((static_cast<int64_t>(workerIndex) * n) / workerCount);
    const int32_t end = static_cast<int32_t>((static_cast<int64_t>(workerIndex + 1) * n) / workerCount);
    updateBoundsRange(world, start, end);
}
} // namespace
#endif

void updateBounds(World& world) {
#if !defined(__wasm__) || defined(__wasm_atomics__)
    if (world.jobSystem != nullptr && world.jobSystem->workerCount > 1 && world.highWater >= 256) {
        world.jobSystem->dispatch(&updateBoundsWorker, &world);
        return;
    }
#endif
    updateBoundsRange(world, 0, world.highWater);
}

int32_t buildSweep(World& world) {
    int32_t count = 0;
    for (int32_t i = 0; i < world.highWater; ++i) {
        if (sweepQueryableFilter(world.sweepRecords[i].filter)) {
            world.sweepOrder[count++] = i;
        }
    }

    int32_t gap = count >> 1;
    while (gap > 0) {
        for (int32_t i = gap; i < count; ++i) {
            const int32_t item = world.sweepOrder[i];
            int32_t j = i;
            while (j >= gap && sweepLess(world, item, world.sweepOrder[j - gap])) {
                world.sweepOrder[j] = world.sweepOrder[j - gap];
                j -= gap;
            }
            world.sweepOrder[j] = item;
        }
        gap >>= 1;
    }
    return count;
}

#if !defined(__wasm__) || defined(__wasm_atomics__)
namespace {

struct BroadphaseJobContext {
    World* world;
    int32_t count;
    NarrowphaseScratch* scratches;
    Contact* contactsPool;
    int32_t contactCapPerWorker;
};

void broadphasePairsWorker(void* rawCtx, int32_t workerIndex, int32_t workerCount) noexcept {
    auto* ctx = static_cast<BroadphaseJobContext*>(rawCtx);
    World& world = *ctx->world;
    const int32_t count = ctx->count;
    const int32_t start = static_cast<int32_t>((static_cast<int64_t>(workerIndex) * count) / workerCount);
    const int32_t end = static_cast<int32_t>((static_cast<int64_t>(workerIndex + 1) * count) / workerCount);

    World localWorld = world;
    localWorld.narrowphaseScratch = &ctx->scratches[workerIndex];
    localWorld.contacts = ctx->contactsPool + (static_cast<size_t>(workerIndex) * static_cast<size_t>(ctx->contactCapPerWorker));
    localWorld.maxContacts = ctx->contactCapPerWorker;
    localWorld.contactCount = 0;
    localWorld.deferCacheStore = true;
    localWorld.statsShapePairs = 0;
    localWorld.m_stepStatistics.cacheLookups = 0;
    localWorld.m_stepStatistics.cacheHits = 0;

    int32_t pairsFound = 0;
    int32_t stack[128];
    for (int32_t i = start; i < end; ++i) {
        const int32_t a = world.sweepOrder[i];
        const SweepRecord& boundsA = world.sweepRecords[a];
        const int32_t stateA = sweepFilterState(boundsA.filter);
        const bool aDynamic = stateA == kBodyDynamic;
        const bool aKinematic = stateA == kBodyKinematic;

        const simd::Float4 qMinX = simd::Float4::splat(boundsA.minX);
        const simd::Float4 qMinY = simd::Float4::splat(boundsA.minY);
        const simd::Float4 qMinZ = simd::Float4::splat(boundsA.minZ);
        const simd::Float4 qMaxX = simd::Float4::splat(boundsA.maxX);
        const simd::Float4 qMaxY = simd::Float4::splat(boundsA.maxY);
        const simd::Float4 qMaxZ = simd::Float4::splat(boundsA.maxZ);

        int32_t sp = 0;
        stack[sp++] = world.bvhRoot;
        while (sp > 0) {
            const int32_t nodeIdx = stack[--sp];
            const Bvh4Node& node = world.bvhNodes[nodeIdx];
            uint32_t mask = bvh4Overlap4(node, qMinX, qMinY, qMinZ, qMaxX, qMaxY, qMaxZ);
            while (mask != 0u) {
                const uint32_t c = static_cast<uint32_t>(__builtin_ctz(mask));
                mask &= mask - 1u;
                const int32_t child = node.children[c];
                if (child == kBvh4Invalid) {
                    continue;
                }
                if (child >= 0) {
                    if (sp < 128) {
                        stack[sp++] = child;
                    }
                } else {
                    const int32_t b = -(child + 1);
                    if (b <= a) {
                        continue;
                    }
                    const SweepRecord& boundsB = world.sweepRecords[b];
                    const int32_t stateB = sweepFilterState(boundsB.filter);
                    const bool bKinematic = stateB == kBodyKinematic;
                    if (!aDynamic && stateB != kBodyDynamic && aKinematic == bKinematic) {
                        continue;
                    }
                    ++pairsFound;
                    collidePair(localWorld, a, b);
                }
            }
        }
    }
    world.broadPairCounts[workerIndex] = pairsFound;
    world.jobSystem->workerContactCounts[workerIndex] = localWorld.contactCount;
    world.jobSystem->workerShapePairs[workerIndex] = localWorld.statsShapePairs;
    world.jobSystem->workerCacheLookups[workerIndex] = localWorld.m_stepStatistics.cacheLookups;
    world.jobSystem->workerCacheHits[workerIndex] = localWorld.m_stepStatistics.cacheHits;
}

} // namespace
#endif

void broadphase(World& world) {
    AXRONE_PHASE(sweepSortScope, world.m_phaseNanoseconds.sweepSort);
    int32_t count = 0;
    for (int32_t i = 0; i < world.highWater; ++i) {
        if (sweepQueryableFilter(world.sweepRecords[i].filter)) {
            world.sweepOrder[count] = i;
            world.bvhItems[count] = i;
            ++count;
        }
    }
    bvh4Build(world, world.bvhItems, count);
    world.bvhDirty = false;
    AXRONE_PHASE_CLOSE(sweepSortScope);

    world.statsShapePairs = 0;
    int64_t broadphasePairs = 0;

    AXRONE_PHASE(pairLoopScope, world.m_phaseNanoseconds.pairLoop);
#if !defined(__wasm__) || defined(__wasm_atomics__)
    if (world.bvhRoot != kBvh4Invalid && world.jobSystem != nullptr && world.jobSystem->workerCount > 1 && count >= 128) {
        JobSystem& js = *world.jobSystem;
        const size_t scratchBytes = sizeof(NarrowphaseScratch) * static_cast<size_t>(JobSystem::kMaxWorkers);
        const size_t contactBytes = sizeof(Contact) * static_cast<size_t>(JobSystem::kMaxWorkers) * static_cast<size_t>(world.maxContacts);
        unsigned char* scratchRaw = nullptr;
        unsigned char* contactRaw = nullptr;
#if defined(__wasm_atomics__)
        if (js.narrowScratchPtr == nullptr || js.narrowScratchBytes < scratchBytes) {
            if (world.bulkArena != nullptr) {
                js.narrowScratchPtr = static_cast<unsigned char*>(world.bulkArena->alloc(scratchBytes, 64));
                js.narrowScratchBytes = js.narrowScratchPtr != nullptr ? scratchBytes : 0;
            }
        }
        if (js.workerContactsPtr == nullptr || js.workerContactCap < world.maxContacts) {
            if (world.bulkArena != nullptr) {
                js.workerContactsPtr = static_cast<unsigned char*>(world.bulkArena->alloc(contactBytes, 64));
                js.workerContactCap = js.workerContactsPtr != nullptr ? world.maxContacts : 0;
            }
        }
        scratchRaw = js.narrowScratchPtr;
        contactRaw = js.workerContactsPtr;
#else
        if (js.narrowScratchStorage.size() < scratchBytes) {
            js.narrowScratchStorage.resize(scratchBytes);
        }
        if (js.workerContactCap < world.maxContacts) {
            js.workerContactCap = world.maxContacts;
            js.workerContactsStorage.resize(contactBytes);
        }
        scratchRaw = js.narrowScratchStorage.data();
        contactRaw = js.workerContactsStorage.data();
#endif
        if (scratchRaw != nullptr && contactRaw != nullptr) {
            auto* scratches = reinterpret_cast<NarrowphaseScratch*>(scratchRaw);
            auto* contactsPool = reinterpret_cast<Contact*>(contactRaw);
            BroadphaseJobContext ctx{ &world, count, scratches, contactsPool, js.workerContactCap };
            js.dispatch(&broadphasePairsWorker, &ctx);

            const int32_t workers = js.workerCount;
            for (int32_t w = 0; w < workers; ++w) {
                broadphasePairs += world.broadPairCounts[w];
                world.statsShapePairs += js.workerShapePairs[w];
                world.m_stepStatistics.cacheLookups += js.workerCacheLookups[w];
                world.m_stepStatistics.cacheHits += js.workerCacheHits[w];

                const Contact* src = contactsPool + (static_cast<size_t>(w) * static_cast<size_t>(js.workerContactCap));
                const int32_t cCount = js.workerContactCounts[w];
                for (int32_t k = 0; k < cCount && world.contactCount < world.maxContacts; ++k) {
                    Contact c = src[k];
                    if (c.sensor == 0) {
                        c.cacheSlot = world.cacheStore(c.a, c.b, c.cacheSlot, c.impN, c.impT1, c.impT2);
                    } else {
                        c.cacheSlot = -1;
                    }
                    world.contacts[world.contactCount++] = c;
                }
            }
            AXRONE_PHASE_CLOSE(pairLoopScope);
            world.statsBroadphasePairs = broadphasePairs;
            world.statsSerialPlusOne = world.stepSerial + 1;
            return;
        }
    }
#endif
    if (world.bvhRoot != kBvh4Invalid) {
        int32_t stack[128];
        for (int32_t i = 0; i < count; ++i) {
            const int32_t a = world.sweepOrder[i];
            const SweepRecord& boundsA = world.sweepRecords[a];
            const int32_t stateA = sweepFilterState(boundsA.filter);
            const bool aDynamic = stateA == kBodyDynamic;
            const bool aKinematic = stateA == kBodyKinematic;

            const simd::Float4 qMinX = simd::Float4::splat(boundsA.minX);
            const simd::Float4 qMinY = simd::Float4::splat(boundsA.minY);
            const simd::Float4 qMinZ = simd::Float4::splat(boundsA.minZ);
            const simd::Float4 qMaxX = simd::Float4::splat(boundsA.maxX);
            const simd::Float4 qMaxY = simd::Float4::splat(boundsA.maxY);
            const simd::Float4 qMaxZ = simd::Float4::splat(boundsA.maxZ);

            int32_t sp = 0;
            stack[sp++] = world.bvhRoot;
            while (sp > 0) {
                const int32_t nodeIdx = stack[--sp];
                const Bvh4Node& node = world.bvhNodes[nodeIdx];
                uint32_t mask = bvh4Overlap4(node, qMinX, qMinY, qMinZ, qMaxX, qMaxY, qMaxZ);
                while (mask != 0u) {
                    const uint32_t c = static_cast<uint32_t>(__builtin_ctz(mask));
                    mask &= mask - 1u;
                    const int32_t child = node.children[c];
                    if (child == kBvh4Invalid) {
                        continue;
                    }
                    if (child >= 0) {
                        if (sp < 128) {
                            stack[sp++] = child;
                        }
                    } else {
                        const int32_t b = -(child + 1);
                        if (b <= a) {
                            continue;
                        }
                        const SweepRecord& boundsB = world.sweepRecords[b];
                        const int32_t stateB = sweepFilterState(boundsB.filter);
                        const bool bKinematic = stateB == kBodyKinematic;
                        if (!aDynamic && stateB != kBodyDynamic && aKinematic == bKinematic) {
                            continue;
                        }

                        ++broadphasePairs;
                        AXRONE_PHASE(collideScope, world.m_phaseNanoseconds.collide);
                        collidePair(world, a, b);
                        AXRONE_PHASE_CLOSE(collideScope);
                    }
                }
            }
        }
    }
    AXRONE_PHASE_CLOSE(pairLoopScope);

    world.statsBroadphasePairs = broadphasePairs;
    world.statsSerialPlusOne = world.stepSerial + 1;
}

}
