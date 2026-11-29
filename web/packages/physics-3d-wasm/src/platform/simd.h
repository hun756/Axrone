#pragma once

#include <stdint.h>

#include "platform/wasm.h"

#if defined(__wasm_simd128__)
    #include <wasm_simd128.h>
    #define AXRONE_SIMD_WASM 1
    #if defined(__wasm_relaxed_simd__)
        #define AXRONE_SIMD_WASM_RELAXED 1
    #endif
#elif defined(__SSE2__) || defined(_M_X64) || defined(_M_AMD64)
    #include <immintrin.h>
    #define AXRONE_SIMD_SSE 1
#elif defined(__ARM_NEON)
    #include <arm_neon.h>
    #define AXRONE_SIMD_NEON 1
#else
    #define AXRONE_SIMD_SCALAR 1
#endif

namespace axrone::physics::simd {

#if defined(AXRONE_SIMD_WASM)

struct Float4 {
    v128_t raw;

    AXRONE_PHYSICS_INLINE static Float4 splat(float x) noexcept { return { wasm_f32x4_splat(x) }; }
    AXRONE_PHYSICS_INLINE static Float4 make(float x, float y, float z, float w) noexcept { return { wasm_f32x4_make(x, y, z, w) }; }
    AXRONE_PHYSICS_INLINE static Float4 load(const float* ptr) noexcept { return { wasm_v128_load(ptr) }; }
    AXRONE_PHYSICS_INLINE static Float4 loadu(const float* ptr) noexcept { return { wasm_v128_load(ptr) }; }
    AXRONE_PHYSICS_INLINE void store(float* ptr) const noexcept { wasm_v128_store(ptr, raw); }
    AXRONE_PHYSICS_INLINE void storeu(float* ptr) const noexcept { wasm_v128_store(ptr, raw); }

    AXRONE_PHYSICS_INLINE Float4 operator+(Float4 b) const noexcept { return { wasm_f32x4_add(raw, b.raw) }; }
    AXRONE_PHYSICS_INLINE Float4 operator-(Float4 b) const noexcept { return { wasm_f32x4_sub(raw, b.raw) }; }
    AXRONE_PHYSICS_INLINE Float4 operator*(Float4 b) const noexcept { return { wasm_f32x4_mul(raw, b.raw) }; }
    AXRONE_PHYSICS_INLINE Float4 operator/(Float4 b) const noexcept { return { wasm_f32x4_div(raw, b.raw) }; }

    AXRONE_PHYSICS_INLINE static Float4 min(Float4 a, Float4 b) noexcept {
#if defined(AXRONE_SIMD_WASM_RELAXED)
        return { wasm_f32x4_relaxed_min(a.raw, b.raw) };
#else
        return { wasm_f32x4_pmin(b.raw, a.raw) };
#endif
    }
    AXRONE_PHYSICS_INLINE static Float4 max(Float4 a, Float4 b) noexcept {
#if defined(AXRONE_SIMD_WASM_RELAXED)
        return { wasm_f32x4_relaxed_max(a.raw, b.raw) };
#else
        return { wasm_f32x4_pmax(b.raw, a.raw) };
#endif
    }
    AXRONE_PHYSICS_INLINE static Float4 fmadd(Float4 a, Float4 b, Float4 c) noexcept {
#if defined(AXRONE_SIMD_WASM_RELAXED)
        return { wasm_f32x4_relaxed_madd(a.raw, b.raw, c.raw) };
#else
        return a * b + c;
#endif
    }
    AXRONE_PHYSICS_INLINE static Float4 abs(Float4 a) noexcept { return { wasm_f32x4_abs(a.raw) }; }

    AXRONE_PHYSICS_INLINE static Float4 cmpLt(Float4 a, Float4 b) noexcept { return { wasm_f32x4_lt(a.raw, b.raw) }; }
    AXRONE_PHYSICS_INLINE static Float4 cmpLe(Float4 a, Float4 b) noexcept { return { wasm_f32x4_le(a.raw, b.raw) }; }
    AXRONE_PHYSICS_INLINE static Float4 cmpGt(Float4 a, Float4 b) noexcept { return { wasm_f32x4_gt(a.raw, b.raw) }; }
    AXRONE_PHYSICS_INLINE static Float4 cmpGe(Float4 a, Float4 b) noexcept { return { wasm_f32x4_ge(a.raw, b.raw) }; }

    AXRONE_PHYSICS_INLINE static Float4 bitAnd(Float4 a, Float4 b) noexcept { return { wasm_v128_and(a.raw, b.raw) }; }
    AXRONE_PHYSICS_INLINE static Float4 bitOr(Float4 a, Float4 b) noexcept { return { wasm_v128_or(a.raw, b.raw) }; }
    AXRONE_PHYSICS_INLINE static Float4 bitAndNot(Float4 a, Float4 b) noexcept { return { wasm_v128_andnot(b.raw, a.raw) }; }
    AXRONE_PHYSICS_INLINE static Float4 select(Float4 mask, Float4 t, Float4 f) noexcept { return { wasm_v128_bitselect(t.raw, f.raw, mask.raw) }; }
    AXRONE_PHYSICS_INLINE static uint32_t movemask(Float4 mask) noexcept { return static_cast<uint32_t>(wasm_i32x4_bitmask(mask.raw)); }
};

#elif defined(AXRONE_SIMD_SSE)

struct Float4 {
    __m128 raw;

    AXRONE_PHYSICS_INLINE static Float4 splat(float x) noexcept { return { _mm_set1_ps(x) }; }
    AXRONE_PHYSICS_INLINE static Float4 make(float x, float y, float z, float w) noexcept { return { _mm_set_ps(w, z, y, x) }; }
    AXRONE_PHYSICS_INLINE static Float4 load(const float* ptr) noexcept { return { _mm_load_ps(ptr) }; }
    AXRONE_PHYSICS_INLINE static Float4 loadu(const float* ptr) noexcept { return { _mm_loadu_ps(ptr) }; }
    AXRONE_PHYSICS_INLINE void store(float* ptr) const noexcept { _mm_store_ps(ptr, raw); }
    AXRONE_PHYSICS_INLINE void storeu(float* ptr) const noexcept { _mm_storeu_ps(ptr, raw); }

    AXRONE_PHYSICS_INLINE Float4 operator+(Float4 b) const noexcept { return { _mm_add_ps(raw, b.raw) }; }
    AXRONE_PHYSICS_INLINE Float4 operator-(Float4 b) const noexcept { return { _mm_sub_ps(raw, b.raw) }; }
    AXRONE_PHYSICS_INLINE Float4 operator*(Float4 b) const noexcept { return { _mm_mul_ps(raw, b.raw) }; }
    AXRONE_PHYSICS_INLINE Float4 operator/(Float4 b) const noexcept { return { _mm_div_ps(raw, b.raw) }; }

    AXRONE_PHYSICS_INLINE static Float4 min(Float4 a, Float4 b) noexcept { return { _mm_min_ps(a.raw, b.raw) }; }
    AXRONE_PHYSICS_INLINE static Float4 max(Float4 a, Float4 b) noexcept { return { _mm_max_ps(a.raw, b.raw) }; }
    AXRONE_PHYSICS_INLINE static Float4 fmadd(Float4 a, Float4 b, Float4 c) noexcept { return a * b + c; }
    AXRONE_PHYSICS_INLINE static Float4 abs(Float4 a) noexcept {
        return { _mm_andnot_ps(_mm_set1_ps(-0.0f), a.raw) };
    }

    AXRONE_PHYSICS_INLINE static Float4 cmpLt(Float4 a, Float4 b) noexcept { return { _mm_cmplt_ps(a.raw, b.raw) }; }
    AXRONE_PHYSICS_INLINE static Float4 cmpLe(Float4 a, Float4 b) noexcept { return { _mm_cmple_ps(a.raw, b.raw) }; }
    AXRONE_PHYSICS_INLINE static Float4 cmpGt(Float4 a, Float4 b) noexcept { return { _mm_cmpgt_ps(a.raw, b.raw) }; }
    AXRONE_PHYSICS_INLINE static Float4 cmpGe(Float4 a, Float4 b) noexcept { return { _mm_cmpge_ps(a.raw, b.raw) }; }

    AXRONE_PHYSICS_INLINE static Float4 bitAnd(Float4 a, Float4 b) noexcept { return { _mm_and_ps(a.raw, b.raw) }; }
    AXRONE_PHYSICS_INLINE static Float4 bitOr(Float4 a, Float4 b) noexcept { return { _mm_or_ps(a.raw, b.raw) }; }
    AXRONE_PHYSICS_INLINE static Float4 bitAndNot(Float4 a, Float4 b) noexcept { return { _mm_andnot_ps(a.raw, b.raw) }; }
    AXRONE_PHYSICS_INLINE static Float4 select(Float4 mask, Float4 t, Float4 f) noexcept {
#if defined(__SSE4_1__) || defined(__AVX__)
        return { _mm_blendv_ps(f.raw, t.raw, mask.raw) };
#else
        return { _mm_or_ps(_mm_and_ps(mask.raw, t.raw), _mm_andnot_ps(mask.raw, f.raw)) };
#endif
    }
    AXRONE_PHYSICS_INLINE static uint32_t movemask(Float4 mask) noexcept { return static_cast<uint32_t>(_mm_movemask_ps(mask.raw)); }
};

#elif defined(AXRONE_SIMD_NEON)

struct Float4 {
    float32x4_t raw;

    AXRONE_PHYSICS_INLINE static Float4 splat(float x) noexcept { return { vdupq_n_f32(x) }; }
    AXRONE_PHYSICS_INLINE static Float4 make(float x, float y, float z, float w) noexcept {
        alignas(16) const float vals[4] = { x, y, z, w };
        return { vld1q_f32(vals) };
    }
    AXRONE_PHYSICS_INLINE static Float4 load(const float* ptr) noexcept { return { vld1q_f32(ptr) }; }
    AXRONE_PHYSICS_INLINE static Float4 loadu(const float* ptr) noexcept { return { vld1q_f32(ptr) }; }
    AXRONE_PHYSICS_INLINE void store(float* ptr) const noexcept { vst1q_f32(ptr, raw); }
    AXRONE_PHYSICS_INLINE void storeu(float* ptr) const noexcept { vst1q_f32(ptr, raw); }

    AXRONE_PHYSICS_INLINE Float4 operator+(Float4 b) const noexcept { return { vaddq_f32(raw, b.raw) }; }
    AXRONE_PHYSICS_INLINE Float4 operator-(Float4 b) const noexcept { return { vsubq_f32(raw, b.raw) }; }
    AXRONE_PHYSICS_INLINE Float4 operator*(Float4 b) const noexcept { return { vmulq_f32(raw, b.raw) }; }
    AXRONE_PHYSICS_INLINE Float4 operator/(Float4 b) const noexcept { return { vdivq_f32(raw, b.raw) }; }

    AXRONE_PHYSICS_INLINE static Float4 min(Float4 a, Float4 b) noexcept { return { vminq_f32(a.raw, b.raw) }; }
    AXRONE_PHYSICS_INLINE static Float4 max(Float4 a, Float4 b) noexcept { return { vmaxq_f32(a.raw, b.raw) }; }
    AXRONE_PHYSICS_INLINE static Float4 fmadd(Float4 a, Float4 b, Float4 c) noexcept { return { vfmaq_f32(c.raw, a.raw, b.raw) }; }
    AXRONE_PHYSICS_INLINE static Float4 abs(Float4 a) noexcept { return { vabsq_f32(a.raw) }; }

    AXRONE_PHYSICS_INLINE static Float4 cmpLt(Float4 a, Float4 b) noexcept { return { vreinterpretq_f32_u32(vcltq_f32(a.raw, b.raw)) }; }
    AXRONE_PHYSICS_INLINE static Float4 cmpLe(Float4 a, Float4 b) noexcept { return { vreinterpretq_f32_u32(vcleq_f32(a.raw, b.raw)) }; }
    AXRONE_PHYSICS_INLINE static Float4 cmpGt(Float4 a, Float4 b) noexcept { return { vreinterpretq_f32_u32(vcgtq_f32(a.raw, b.raw)) }; }
    AXRONE_PHYSICS_INLINE static Float4 cmpGe(Float4 a, Float4 b) noexcept { return { vreinterpretq_f32_u32(vcgeq_f32(a.raw, b.raw)) }; }

    AXRONE_PHYSICS_INLINE static Float4 bitAnd(Float4 a, Float4 b) noexcept { return { vreinterpretq_f32_u32(vandq_u32(vreinterpretq_u32_f32(a.raw), vreinterpretq_u32_f32(b.raw))) }; }
    AXRONE_PHYSICS_INLINE static Float4 bitOr(Float4 a, Float4 b) noexcept { return { vreinterpretq_f32_u32(vorrq_u32(vreinterpretq_u32_f32(a.raw), vreinterpretq_u32_f32(b.raw))) }; }
    AXRONE_PHYSICS_INLINE static Float4 bitAndNot(Float4 a, Float4 b) noexcept { return { vreinterpretq_f32_u32(vbicq_u32(vreinterpretq_u32_f32(b.raw), vreinterpretq_u32_f32(a.raw))) }; }
    AXRONE_PHYSICS_INLINE static Float4 select(Float4 mask, Float4 t, Float4 f) noexcept { return { vbslq_f32(vreinterpretq_u32_f32(mask.raw), t.raw, f.raw) }; }
    AXRONE_PHYSICS_INLINE static uint32_t movemask(Float4 mask) noexcept {
        const uint32x4_t m = vshrq_n_u32(vreinterpretq_u32_f32(mask.raw), 31);
        return (vgetq_lane_u32(m, 0) | (vgetq_lane_u32(m, 1) << 1) | (vgetq_lane_u32(m, 2) << 2) | (vgetq_lane_u32(m, 3) << 3));
    }
};

#else

struct Float4 {
    float v[4];

    AXRONE_PHYSICS_INLINE static Float4 splat(float x) noexcept { return { { x, x, x, x } }; }
    AXRONE_PHYSICS_INLINE static Float4 make(float x, float y, float z, float w) noexcept { return { { x, y, z, w } }; }
    AXRONE_PHYSICS_INLINE static Float4 load(const float* ptr) noexcept { return { { ptr[0], ptr[1], ptr[2], ptr[3] } }; }
    AXRONE_PHYSICS_INLINE static Float4 loadu(const float* ptr) noexcept { return { { ptr[0], ptr[1], ptr[2], ptr[3] } }; }
    AXRONE_PHYSICS_INLINE void store(float* ptr) const noexcept { ptr[0] = v[0]; ptr[1] = v[1]; ptr[2] = v[2]; ptr[3] = v[3]; }
    AXRONE_PHYSICS_INLINE void storeu(float* ptr) const noexcept { store(ptr); }

    AXRONE_PHYSICS_INLINE Float4 operator+(Float4 b) const noexcept { return make(v[0] + b.v[0], v[1] + b.v[1], v[2] + b.v[2], v[3] + b.v[3]); }
    AXRONE_PHYSICS_INLINE Float4 operator-(Float4 b) const noexcept { return make(v[0] - b.v[0], v[1] - b.v[1], v[2] - b.v[2], v[3] - b.v[3]); }
    AXRONE_PHYSICS_INLINE Float4 operator*(Float4 b) const noexcept { return make(v[0] * b.v[0], v[1] * b.v[1], v[2] * b.v[2], v[3] * b.v[3]); }
    AXRONE_PHYSICS_INLINE Float4 operator/(Float4 b) const noexcept { return make(v[0] / b.v[0], v[1] / b.v[1], v[2] / b.v[2], v[3] / b.v[3]); }

    AXRONE_PHYSICS_INLINE static Float4 min(Float4 a, Float4 b) noexcept {
        return make(a.v[0] < b.v[0] ? a.v[0] : b.v[0], a.v[1] < b.v[1] ? a.v[1] : b.v[1], a.v[2] < b.v[2] ? a.v[2] : b.v[2], a.v[3] < b.v[3] ? a.v[3] : b.v[3]);
    }
    AXRONE_PHYSICS_INLINE static Float4 max(Float4 a, Float4 b) noexcept {
        return make(a.v[0] > b.v[0] ? a.v[0] : b.v[0], a.v[1] > b.v[1] ? a.v[1] : b.v[1], a.v[2] > b.v[2] ? a.v[2] : b.v[2], a.v[3] > b.v[3] ? a.v[3] : b.v[3]);
    }
    AXRONE_PHYSICS_INLINE static Float4 fmadd(Float4 a, Float4 b, Float4 c) noexcept { return a * b + c; }
    AXRONE_PHYSICS_INLINE static Float4 abs(Float4 a) noexcept {
        return make(a.v[0] < 0 ? -a.v[0] : a.v[0], a.v[1] < 0 ? -a.v[1] : a.v[1], a.v[2] < 0 ? -a.v[2] : a.v[2], a.v[3] < 0 ? -a.v[3] : a.v[3]);
    }

    AXRONE_PHYSICS_INLINE static uint32_t maskBits(bool b) noexcept { return b ? 0xFFFFFFFFu : 0u; }
    AXRONE_PHYSICS_INLINE static Float4 fromBits(uint32_t b0, uint32_t b1, uint32_t b2, uint32_t b3) noexcept {
        Float4 r{};
        const uint32_t u[4] = { b0, b1, b2, b3 };
        __builtin_memcpy(r.v, u, sizeof(r.v));
        return r;
    }

    AXRONE_PHYSICS_INLINE static Float4 cmpLt(Float4 a, Float4 b) noexcept { return fromBits(maskBits(a.v[0] < b.v[0]), maskBits(a.v[1] < b.v[1]), maskBits(a.v[2] < b.v[2]), maskBits(a.v[3] < b.v[3])); }
    AXRONE_PHYSICS_INLINE static Float4 cmpLe(Float4 a, Float4 b) noexcept { return fromBits(maskBits(a.v[0] <= b.v[0]), maskBits(a.v[1] <= b.v[1]), maskBits(a.v[2] <= b.v[2]), maskBits(a.v[3] <= b.v[3])); }
    AXRONE_PHYSICS_INLINE static Float4 cmpGt(Float4 a, Float4 b) noexcept { return fromBits(maskBits(a.v[0] > b.v[0]), maskBits(a.v[1] > b.v[1]), maskBits(a.v[2] > b.v[2]), maskBits(a.v[3] > b.v[3])); }
    AXRONE_PHYSICS_INLINE static Float4 cmpGe(Float4 a, Float4 b) noexcept { return fromBits(maskBits(a.v[0] >= b.v[0]), maskBits(a.v[1] >= b.v[1]), maskBits(a.v[2] >= b.v[2]), maskBits(a.v[3] >= b.v[3])); }

    AXRONE_PHYSICS_INLINE static Float4 bitAnd(Float4 a, Float4 b) noexcept {
        uint32_t ua[4], ub[4];
        __builtin_memcpy(ua, a.v, sizeof(ua));
        __builtin_memcpy(ub, b.v, sizeof(ub));
        return fromBits(ua[0] & ub[0], ua[1] & ub[1], ua[2] & ub[2], ua[3] & ub[3]);
    }
    AXRONE_PHYSICS_INLINE static Float4 bitOr(Float4 a, Float4 b) noexcept {
        uint32_t ua[4], ub[4];
        __builtin_memcpy(ua, a.v, sizeof(ua));
        __builtin_memcpy(ub, b.v, sizeof(ub));
        return fromBits(ua[0] | ub[0], ua[1] | ub[1], ua[2] | ub[2], ua[3] | ub[3]);
    }
    AXRONE_PHYSICS_INLINE static Float4 bitAndNot(Float4 a, Float4 b) noexcept {
        uint32_t ua[4], ub[4];
        __builtin_memcpy(ua, a.v, sizeof(ua));
        __builtin_memcpy(ub, b.v, sizeof(ub));
        return fromBits(~ua[0] & ub[0], ~ua[1] & ub[1], ~ua[2] & ub[2], ~ua[3] & ub[3]);
    }
    AXRONE_PHYSICS_INLINE static Float4 select(Float4 mask, Float4 t, Float4 f) noexcept {
        uint32_t um[4], ut[4], uf[4];
        __builtin_memcpy(um, mask.v, sizeof(um));
        __builtin_memcpy(ut, t.v, sizeof(ut));
        __builtin_memcpy(uf, f.v, sizeof(uf));
        return fromBits((um[0] & ut[0]) | (~um[0] & uf[0]), (um[1] & ut[1]) | (~um[1] & uf[1]), (um[2] & ut[2]) | (~um[2] & uf[2]), (um[3] & ut[3]) | (~um[3] & uf[3]));
    }
    AXRONE_PHYSICS_INLINE static uint32_t movemask(Float4 mask) noexcept {
        uint32_t um[4];
        __builtin_memcpy(um, mask.v, sizeof(um));
        return ((um[0] >> 31) & 1u) | (((um[1] >> 31) & 1u) << 1) | (((um[2] >> 31) & 1u) << 2) | (((um[3] >> 31) & 1u) << 3);
    }
};

#endif

} // namespace axrone::physics::simd
