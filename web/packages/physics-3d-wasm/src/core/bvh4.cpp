#include "core/bvh4.h"

#include "core/world.h"

namespace axrone::physics {

namespace {

struct BoundsBox {
    float minX, minY, minZ;
    float maxX, maxY, maxZ;
};

AXRONE_PHYSICS_INLINE BoundsBox emptyBounds() noexcept {
    return { kFloatMax, kFloatMax, kFloatMax, -kFloatMax, -kFloatMax, -kFloatMax };
}

AXRONE_PHYSICS_INLINE void expandBounds(BoundsBox& box, const SweepRecord& r) noexcept {
    if (r.minX < box.minX) box.minX = r.minX;
    if (r.minY < box.minY) box.minY = r.minY;
    if (r.minZ < box.minZ) box.minZ = r.minZ;
    if (r.maxX > box.maxX) box.maxX = r.maxX;
    if (r.maxY > box.maxY) box.maxY = r.maxY;
    if (r.maxZ > box.maxZ) box.maxZ = r.maxZ;
}

AXRONE_PHYSICS_INLINE float centroidAxis(const SweepRecord& r, int32_t axis) noexcept {
    if (axis == 0) return 0.5f * (r.minX + r.maxX);
    if (axis == 1) return 0.5f * (r.minY + r.maxY);
    return 0.5f * (r.minZ + r.maxZ);
}

int32_t partitionRange(const World& world, int32_t* items, int32_t start, int32_t end) noexcept {
    if (end - start <= 1) {
        return start;
    }

    float cMin[3] = { kFloatMax, kFloatMax, kFloatMax };
    float cMax[3] = { -kFloatMax, -kFloatMax, -kFloatMax };
    for (int32_t i = start; i < end; ++i) {
        const SweepRecord& r = world.sweepRecords[items[i]];
        const float cx = 0.5f * (r.minX + r.maxX);
        const float cy = 0.5f * (r.minY + r.maxY);
        const float cz = 0.5f * (r.minZ + r.maxZ);
        if (cx < cMin[0]) cMin[0] = cx; if (cx > cMax[0]) cMax[0] = cx;
        if (cy < cMin[1]) cMin[1] = cy; if (cy > cMax[1]) cMax[1] = cy;
        if (cz < cMin[2]) cMin[2] = cz; if (cz > cMax[2]) cMax[2] = cz;
    }

    const float sx = cMax[0] - cMin[0];
    const float sy = cMax[1] - cMin[1];
    const float sz = cMax[2] - cMin[2];
    int32_t axis = 0;
    if (sy > sx && sy >= sz) axis = 1;
    else if (sz > sx && sz > sy) axis = 2;

    const float mid = 0.5f * (cMin[axis] + cMax[axis]);
    int32_t left = start;
    int32_t right = end - 1;
    if (cMax[axis] > cMin[axis]) {
        while (left <= right) {
            while (left <= right && centroidAxis(world.sweepRecords[items[left]], axis) <= mid) {
                ++left;
            }
            while (left <= right && centroidAxis(world.sweepRecords[items[right]], axis) > mid) {
                --right;
            }
            if (left < right) {
                const int32_t tmp = items[left];
                items[left] = items[right];
                items[right] = tmp;
                ++left;
                --right;
            }
        }
    }

    if (left <= start || left >= end) {
        left = start + ((end - start) >> 1);
    }
    return left;
}

void initEmptyNode(Bvh4Node& node) noexcept {
    for (int32_t c = 0; c < 4; ++c) {
        node.minX[c] = kFloatMax;
        node.minY[c] = kFloatMax;
        node.minZ[c] = kFloatMax;
        node.maxX[c] = -kFloatMax;
        node.maxY[c] = -kFloatMax;
        node.maxZ[c] = -kFloatMax;
        node.children[c] = kBvh4Invalid;
    }
    node.childCount = 0;
}

int32_t buildRecursive(World& world, int32_t* items, int32_t start, int32_t end) noexcept {
    const int32_t count = end - start;
    if (count <= 0) {
        return kBvh4Invalid;
    }
    if (count == 1) {
        return -(items[start] + 1);
    }

    if (world.bvhNodeCount >= world.bvhNodeCapacity) {
        return -(items[start] + 1);
    }

    const int32_t nodeIdx = world.bvhNodeCount++;
    Bvh4Node& node = world.bvhNodes[nodeIdx];
    initEmptyNode(node);

    // Split into up to 4 spatial buckets: [start, mid) -> [start, q1) + [q1, mid), [mid, end) -> [mid, q3) + [q3, end)
    const int32_t mid = partitionRange(world, items, start, end);
    int32_t ranges[5];
    int32_t rangeCount = 0;

    if (count <= 4) {
        for (int32_t i = 0; i < count; ++i) {
            ranges[i] = start + i;
        }
        ranges[count] = end;
        rangeCount = count;
    } else {
        const int32_t q1 = (mid - start > 1) ? partitionRange(world, items, start, mid) : start;
        const int32_t q3 = (end - mid > 1) ? partitionRange(world, items, mid, end) : mid;

        ranges[0] = start;
        int32_t cursor = 1;
        if (q1 > start && q1 < mid) ranges[cursor++] = q1;
        if (mid > ranges[cursor - 1] && mid < end) ranges[cursor++] = mid;
        if (q3 > ranges[cursor - 1] && q3 < end) ranges[cursor++] = q3;
        ranges[cursor] = end;
        rangeCount = cursor;
    }

    for (int32_t c = 0; c < rangeCount; ++c) {
        const int32_t rStart = ranges[c];
        const int32_t rEnd = ranges[c + 1];
        if (rEnd - rStart == 1) {
            const SweepRecord& r = world.sweepRecords[items[rStart]];
            node.minX[c] = r.minX;
            node.minY[c] = r.minY;
            node.minZ[c] = r.minZ;
            node.maxX[c] = r.maxX;
            node.maxY[c] = r.maxY;
            node.maxZ[c] = r.maxZ;
            node.children[c] = -(items[rStart] + 1);
            continue;
        }
        BoundsBox childBox = emptyBounds();
        for (int32_t i = rStart; i < rEnd; ++i) {
            expandBounds(childBox, world.sweepRecords[items[i]]);
        }
        node.minX[c] = childBox.minX;
        node.minY[c] = childBox.minY;
        node.minZ[c] = childBox.minZ;
        node.maxX[c] = childBox.maxX;
        node.maxY[c] = childBox.maxY;
        node.maxZ[c] = childBox.maxZ;
        node.children[c] = buildRecursive(world, items, rStart, rEnd);
    }

    node.childCount = static_cast<uint32_t>(rangeCount);
    return nodeIdx;
}

} // namespace

void bvh4Build(World& world, const int32_t* items, int32_t count) {
    world.bvhNodeCount = 0;
    world.bvhRoot = kBvh4Invalid;
    if (count <= 0 || world.bvhNodes == nullptr || world.bvhItems == nullptr) {
        return;
    }

    if (world.bvhItems != items) {
        for (int32_t i = 0; i < count; ++i) {
            world.bvhItems[i] = items[i];
        }
    }

    if (count == 1) {
        // Wrap single leaf in root node so queries always start at node 0 uniformly
        Bvh4Node& root = world.bvhNodes[0];
        initEmptyNode(root);
        const SweepRecord& r = world.sweepRecords[items[0]];
        root.minX[0] = r.minX;
        root.minY[0] = r.minY;
        root.minZ[0] = r.minZ;
        root.maxX[0] = r.maxX;
        root.maxY[0] = r.maxY;
        root.maxZ[0] = r.maxZ;
        root.children[0] = -(items[0] + 1);
        root.childCount = 1;
        world.bvhNodeCount = 1;
        world.bvhRoot = 0;
        return;
    }

    world.bvhRoot = buildRecursive(world, world.bvhItems, 0, count);
}

} // namespace axrone::physics
