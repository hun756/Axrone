#pragma once

#include "core/math.h"

namespace axrone::physics {

struct alignas(16) Contact {
    int32_t a;
    int32_t b;
    Vec3 normal;
    float pen;
    Vec3 t1;
    Vec3 t2;
    Vec3 ra;
    Vec3 rb;
    float massN;
    float massT1;
    float massT2;
    float impN;
    float impT1;
    float impT2;
    float friction;
    float restitution;
    float velocityBias;
    int32_t normalMode;
    Vec3 localNormal;
    Vec3 localA;
    Vec3 localB;
    int32_t cacheSlot;
    int32_t sensor;
    int32_t shapeA;
    int32_t shapeB;
};

struct PackedContact {
    int32_t a;
    int32_t b;
    float nx;
    float ny;
    float nz;
    float pen;
};

struct alignas(16) SolverContact {
    Vec3 angNA;
    Vec3 angNB;
    Vec3 angT1A;
    Vec3 angT1B;
    Vec3 angT2A;
    Vec3 angT2B;
    float invMassA;
    float invMassB;
};

struct alignas(16) SolverBatch4 {
    int32_t bodyA[4];
    int32_t bodyB[4];
    int32_t contactIdx[4];
    float nX[4], nY[4], nZ[4];
    float t1X[4], t1Y[4], t1Z[4];
    float t2X[4], t2Y[4], t2Z[4];
    float raX[4], raY[4], raZ[4];
    float rbX[4], rbY[4], rbZ[4];
    float angNAx[4], angNAy[4], angNAz[4];
    float angNBx[4], angNBy[4], angNBz[4];
    float angT1Ax[4], angT1Ay[4], angT1Az[4];
    float angT1Bx[4], angT1By[4], angT1Bz[4];
    float angT2Ax[4], angT2Ay[4], angT2Az[4];
    float angT2Bx[4], angT2By[4], angT2Bz[4];
    float invMassA[4], invMassB[4];
    float massN[4], massT1[4], massT2[4];
    float friction[4], velocityBias[4];
    float impN[4], impT1[4], impT2[4];
};

struct CacheEntry {
    int32_t keyA;
    int32_t keyB;
    int32_t feature;
    float impN;
    float impT1;
    float impT2;
};

static_assert(sizeof(Contact) == 224, "contact record size must stay fixed");
static_assert(alignof(Contact) == 16, "contact record must stay vector aligned");
static_assert(sizeof(PackedContact) == 24, "packed contact record must stay 24 bytes");
static_assert(sizeof(CacheEntry) == 24, "warm start cache entry size must stay fixed");

}
