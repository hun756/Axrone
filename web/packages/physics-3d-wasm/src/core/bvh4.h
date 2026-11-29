#pragma once

#include <stdint.h>

#include "platform/math.h"
#include "platform/simd.h"

namespace axrone::physics {

struct World;
struct SweepRecord;

constexpr int32_t kBvh4Invalid = 0x7FFFFFFF;

/// <summary>
/// 4-way SoA BVH node (128 bytes, 64-byte cache-line aligned).
/// All 4 child AABBs are stored in contiguous 16-byte SIMD lanes so
/// ray/box queries test 4 children simultaneously via <see cref="simd::Float4"/>.
/// Child encoding: >= 0 is an internal node index; < 0 (and != kBvh4Invalid) is leaf -(bodyId + 1).
/// </summary>
struct alignas(64) Bvh4Node {
    float minX[4];
    float minY[4];
    float minZ[4];
    float maxX[4];
    float maxY[4];
    float maxZ[4];
    int32_t children[4];
    uint32_t childCount;
    uint32_t pad[3];
};

static_assert(sizeof(Bvh4Node) == 128, "Bvh4Node must be exactly two 64-byte cache lines");

/// <summary>Builds the 4-wide SIMD BVH over <paramref name="items"/>[0..<paramref name="count"/>).</summary>
void bvh4Build(World& world, const int32_t* items, int32_t count);

/// <summary>Tests a ray against 4 child AABBs simultaneously; returns a 4-bit hit mask.</summary>
AXRONE_PHYSICS_INLINE uint32_t bvh4RayIntersect4(
    const Bvh4Node& node,
    simd::Float4 ox,
    simd::Float4 oy,
    simd::Float4 oz,
    simd::Float4 invDx,
    simd::Float4 invDy,
    simd::Float4 invDz,
    simd::Float4 maxDist) noexcept {
    using namespace simd;
    const Float4 zero = Float4::splat(0.0f);

    const Float4 tx0 = (Float4::load(node.minX) - ox) * invDx;
    const Float4 tx1 = (Float4::load(node.maxX) - ox) * invDx;
    Float4 tmin = Float4::max(zero, Float4::min(tx0, tx1));
    Float4 tmax = Float4::min(maxDist, Float4::max(tx0, tx1));

    const Float4 ty0 = (Float4::load(node.minY) - oy) * invDy;
    const Float4 ty1 = (Float4::load(node.maxY) - oy) * invDy;
    tmin = Float4::max(tmin, Float4::min(ty0, ty1));
    tmax = Float4::min(tmax, Float4::max(ty0, ty1));

    const Float4 tz0 = (Float4::load(node.minZ) - oz) * invDz;
    const Float4 tz1 = (Float4::load(node.maxZ) - oz) * invDz;
    tmin = Float4::max(tmin, Float4::min(tz0, tz1));
    tmax = Float4::min(tmax, Float4::max(tz0, tz1));

    return Float4::movemask(Float4::cmpLe(tmin, tmax));
}

/// <summary>Tests a query AABB against 4 child AABBs simultaneously; returns a 4-bit overlap mask.</summary>
AXRONE_PHYSICS_INLINE uint32_t bvh4Overlap4(
    const Bvh4Node& node,
    simd::Float4 qMinX,
    simd::Float4 qMinY,
    simd::Float4 qMinZ,
    simd::Float4 qMaxX,
    simd::Float4 qMaxY,
    simd::Float4 qMaxZ) noexcept {
    using namespace simd;
    const Float4 hx = Float4::bitAnd(
        Float4::cmpLe(Float4::load(node.minX), qMaxX),
        Float4::cmpGe(Float4::load(node.maxX), qMinX));
    const Float4 hy = Float4::bitAnd(
        Float4::cmpLe(Float4::load(node.minY), qMaxY),
        Float4::cmpGe(Float4::load(node.maxY), qMinY));
    const Float4 hz = Float4::bitAnd(
        Float4::cmpLe(Float4::load(node.minZ), qMaxZ),
        Float4::cmpGe(Float4::load(node.maxZ), qMinZ));
    return Float4::movemask(Float4::bitAnd(Float4::bitAnd(hx, hy), hz));
}

} // namespace axrone::physics
