#pragma once

#include <stdint.h>

#if !defined(__wasm__)
    #include <atomic>
    #include <condition_variable>
    #include <mutex>
    #include <thread>
    #include <vector>
    #if defined(__SSE2__) || defined(_M_X64) || defined(_M_AMD64)
        #include <immintrin.h>
        #define AXRONE_PAUSE() _mm_pause()
    #else
        #define AXRONE_PAUSE() ((void)0)
    #endif
#endif

namespace axrone::physics {

class Arena;
struct Contact;

using JobFn = void (*)(void* ctx, int32_t workerIndex, int32_t workerCount);

#if defined(__wasm__) && !defined(__wasm_atomics__)

struct JobSystem {
    int32_t workerCount = 1;
    void init(int32_t) noexcept { workerCount = 1; }
    void shutdown() noexcept {}
    void dispatch(JobFn fn, void* ctx) noexcept { fn(ctx, 0, 1); }
};

#elif defined(__wasm__) && defined(__wasm_atomics__)

struct JobSystem {
    static constexpr int32_t kMaxWorkers = 8;

    int32_t workerCount = 1;
    int32_t generation = 0;
    int32_t completed = 0;
    int32_t stop = 0;
    JobFn currentFn = nullptr;
    void* currentCtx = nullptr;

    unsigned char* narrowScratchPtr = nullptr;
    size_t narrowScratchBytes = 0;
    unsigned char* workerContactsPtr = nullptr;
    int32_t workerContactCap = 0;
    int32_t workerContactCounts[kMaxWorkers] = {};
    int64_t workerShapePairs[kMaxWorkers] = {};
    uint32_t workerCacheLookups[kMaxWorkers] = {};
    uint32_t workerCacheHits[kMaxWorkers] = {};

    void init(int32_t requestedThreads) noexcept {
        if (requestedThreads < 1) requestedThreads = 1;
        if (requestedThreads > kMaxWorkers) requestedThreads = kMaxWorkers;
        workerCount = requestedThreads;
        __atomic_store_n(&stop, 0, __ATOMIC_RELEASE);
        __atomic_store_n(&completed, 0, __ATOMIC_RELEASE);
    }

    void shutdown() noexcept {
        __atomic_store_n(&stop, 1, __ATOMIC_RELEASE);
        __atomic_add_fetch(&generation, 1, __ATOMIC_SEQ_CST);
        __builtin_wasm_memory_atomic_notify(&generation, kMaxWorkers);
    }

    void dispatch(JobFn fn, void* ctx) noexcept {
        if (workerCount <= 1) {
            fn(ctx, 0, 1);
            return;
        }
        currentFn = fn;
        currentCtx = ctx;
        __atomic_store_n(&completed, 0, __ATOMIC_RELEASE);
        __atomic_add_fetch(&generation, 1, __ATOMIC_SEQ_CST);
        __builtin_wasm_memory_atomic_notify(&generation, workerCount - 1);

        fn(ctx, 0, workerCount);

        const int32_t expected = workerCount - 1;
        while (__atomic_load_n(&completed, __ATOMIC_ACQUIRE) < expected) {
            // Browser main thread cannot call memory.atomic.wait32; spin until workers finish.
        }
        currentFn = nullptr;
        currentCtx = nullptr;
    }

    void workerLoop(int32_t workerIndex) noexcept {
        int32_t seenGen = __atomic_load_n(&generation, __ATOMIC_ACQUIRE);
        while (true) {
            const int32_t curGen = __atomic_load_n(&generation, __ATOMIC_ACQUIRE);
            if (__atomic_load_n(&stop, __ATOMIC_ACQUIRE) != 0) {
                break;
            }
            if (curGen == seenGen) {
                __builtin_wasm_memory_atomic_wait32(&generation, curGen, -1);
                continue;
            }
            seenGen = curGen;
            JobFn fn = currentFn;
            void* ctx = currentCtx;
            if (fn != nullptr && workerIndex < workerCount) {
                fn(ctx, workerIndex, workerCount);
            }
            __atomic_fetch_add(&completed, 1, __ATOMIC_RELEASE);
        }
    }
};

#else

/// <summary>
/// Non-copyable RAII persistent worker pool for native x64/ARM64 physics execution.
/// Owns worker-local scratch buffers so zero heap allocations occur during steady-state steps.
/// </summary>
struct JobSystem {
    static constexpr int32_t kMaxWorkers = 8;

    int32_t workerCount = 1;
    std::thread threads[kMaxWorkers - 1];
    std::mutex mutex;
    std::condition_variable wakeCv;
    std::condition_variable doneCv;
    std::atomic<int32_t> generation{ 0 };
    std::atomic<int32_t> completed{ 0 };
    bool stop = false;
    JobFn currentFn = nullptr;
    void* currentCtx = nullptr;

    // RAII worker-local narrowphase storage (zero raw new/delete).
    std::vector<unsigned char> narrowScratchStorage;
    std::vector<unsigned char> workerContactsStorage;
    int32_t workerContactCap = 0;
    int32_t workerContactCounts[kMaxWorkers] = {};
    int64_t workerShapePairs[kMaxWorkers] = {};
    uint32_t workerCacheLookups[kMaxWorkers] = {};
    uint32_t workerCacheHits[kMaxWorkers] = {};

    JobSystem() = default;
    JobSystem(const JobSystem&) = delete;
    JobSystem& operator=(const JobSystem&) = delete;
    JobSystem(JobSystem&&) = delete;
    JobSystem& operator=(JobSystem&&) = delete;

    ~JobSystem() noexcept {
        shutdown();
    }

    void init(int32_t requestedThreads) noexcept {
        shutdown();
        if (requestedThreads <= 0) {
            const unsigned hw = std::thread::hardware_concurrency();
            requestedThreads = hw > 0 ? static_cast<int32_t>(hw) : 1;
        }
        if (requestedThreads > kMaxWorkers) {
            requestedThreads = kMaxWorkers;
        }
        if (requestedThreads < 1) {
            requestedThreads = 1;
        }
        workerCount = requestedThreads;
        stop = false;
        generation.store(0, std::memory_order_relaxed);
        completed.store(0, std::memory_order_relaxed);

        const int32_t bg = workerCount - 1;
        for (int32_t i = 0; i < bg; ++i) {
            const int32_t idx = i + 1;
            threads[i] = std::thread([this, idx]() { workerLoop(idx); });
        }
    }

    void shutdown() noexcept {
        const int32_t bg = workerCount - 1;
        if (bg > 0) {
            {
                std::lock_guard<std::mutex> lock(mutex);
                stop = true;
                generation.fetch_add(1, std::memory_order_release);
            }
            wakeCv.notify_all();
            for (int32_t i = 0; i < bg; ++i) {
                if (threads[i].joinable()) {
                    threads[i].join();
                }
            }
        }
        narrowScratchStorage.clear();
        workerContactsStorage.clear();
        workerContactCap = 0;
        workerCount = 1;
        stop = false;
    }

    void dispatch(JobFn fn, void* ctx) noexcept {
        const int32_t bg = workerCount - 1;
        if (bg <= 0) {
            fn(ctx, 0, 1);
            return;
        }

        {
            std::lock_guard<std::mutex> lock(mutex);
            currentFn = fn;
            currentCtx = ctx;
            completed.store(0, std::memory_order_relaxed);
            generation.fetch_add(1, std::memory_order_release);
        }
        wakeCv.notify_all();

        // Main thread runs worker 0.
        fn(ctx, 0, workerCount);

        for (int32_t s = 0; s < 64 && completed.load(std::memory_order_acquire) < bg; ++s) {
            AXRONE_PAUSE();
        }
        if (completed.load(std::memory_order_acquire) < bg) {
            std::unique_lock<std::mutex> lock(mutex);
            doneCv.wait(lock, [&]() { return completed.load(std::memory_order_acquire) >= bg; });
        }
    }

private:
    void workerLoop(int32_t workerIndex) noexcept {
        int32_t seenGen = 0;
        const int32_t bg = workerCount - 1;
        while (true) {
            int32_t curGen = generation.load(std::memory_order_acquire);
            if (curGen == seenGen) {
                std::unique_lock<std::mutex> lock(mutex);
                wakeCv.wait(lock, [&]() {
                    return stop || generation.load(std::memory_order_acquire) != seenGen;
                });
                if (stop) {
                    return;
                }
                curGen = generation.load(std::memory_order_acquire);
            }
            if (stop) {
                return;
            }
            seenGen = curGen;
            JobFn fn = currentFn;
            void* ctx = currentCtx;
            if (fn != nullptr) {
                fn(ctx, workerIndex, workerCount);
            }
            if (completed.fetch_add(1, std::memory_order_acq_rel) + 1 == bg) {
                std::lock_guard<std::mutex> lock(mutex);
                doneCv.notify_one();
            }
        }
    }
};

#endif

} // namespace axrone::physics
