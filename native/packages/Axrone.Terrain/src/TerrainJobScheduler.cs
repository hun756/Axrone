using System.Buffers;

namespace Axrone.Terrain;

/// <summary>
/// Multi-core NativeAOT background job dispatcher for heavy terrain authoring
/// and streaming operations. Uses .NET <see cref="ThreadPool"/> and
/// <see cref="Parallel.For(int, int, Action{int})"/> with <see cref="ArrayPool{T}.Shared"/>
/// scratch buffers — zero message serialization and zero buffer-copy overhead.
/// </summary>
public static class TerrainJobScheduler
{
    /// <summary>Runs deterministic hydraulic erosion asynchronously on the thread pool.</summary>
    public static Task RunHydraulicErosionAsync(
        Memory<float> heights,
        TerrainDescriptor descriptor,
        HydraulicErosionOptions? options = null,
        CancellationToken cancellationToken = default)
    {
        descriptor.Validate();
        HydraulicErosionOptions opts = options ?? new HydraulicErosionOptions();
        return Task.Run(() =>
        {
            cancellationToken.ThrowIfCancellationRequested();
            TerrainErosion.ApplyHydraulic(heights.Span, descriptor, opts);
        }, cancellationToken);
    }

    /// <summary>
    /// Runs lock-free multi-core thermal erosion across all CPU cores using
    /// <see cref="Parallel.For(int, int, ParallelOptions, Action{int})"/> and a
    /// pooled double-buffered scratch array from <see cref="ArrayPool{T}.Shared"/>.
    /// </summary>
    public static Task RunThermalErosionParallelAsync(
        Memory<float> heights,
        TerrainDescriptor descriptor,
        ThermalErosionOptions? options = null,
        CancellationToken cancellationToken = default)
    {
        descriptor.Validate();
        ThermalErosionOptions opts = options ?? new ThermalErosionOptions();
        return Task.Run(() => ApplyThermalParallel(heights.Span, descriptor, opts, cancellationToken), cancellationToken);
    }

    /// <summary>Runs spline corridor carving asynchronously on the thread pool.</summary>
    public static Task<int> RunCorridorCarveAsync(
        Memory<float> heights,
        TerrainDescriptor descriptor,
        CorridorCarveOptions options,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(options);
        descriptor.Validate();
        return Task.Run(() =>
        {
            cancellationToken.ThrowIfCancellationRequested();
            return ShaperCorridor.ApplyCarve(heights.Span, descriptor, options);
        }, cancellationToken);
    }

    /// <summary>Compresses a heightfield into `.wfz` format asynchronously on the thread pool.</summary>
    public static Task<byte[]> RunWfzEncodeAsync(
        ReadOnlyMemory<float> heights,
        int resolution,
        CancellationToken cancellationToken = default) =>
        Task.Run(() =>
        {
            cancellationToken.ThrowIfCancellationRequested();
            return WfzCodec.Encode(heights.Span, resolution);
        }, cancellationToken);

    /// <summary>Decompresses a `.wfz` payload asynchronously on the thread pool.</summary>
    public static Task<(float[] Heights, int Resolution)> RunWfzDecodeAsync(
        ReadOnlyMemory<byte> payload,
        CancellationToken cancellationToken = default) =>
        Task.Run(() =>
        {
            cancellationToken.ThrowIfCancellationRequested();
            float[] heights = WfzCodec.Decode(payload.Span, out int resolution);
            return (heights, resolution);
        }, cancellationToken);

    /// <summary>
    /// Synchronous multi-core thermal erosion using double-buffered Jacobi relaxation
    /// across CPU cores with zero heap allocation beyond <see cref="ArrayPool{T}.Shared"/>.
    /// </summary>
    public static void ApplyThermalParallel(
        Span<float> heights,
        TerrainDescriptor descriptor,
        ThermalErosionOptions options,
        CancellationToken cancellationToken = default)
    {
        descriptor.Validate();
        int res = descriptor.Resolution;
        int len = res * res;
        if (heights.Length != len)
        {
            throw new TerrainException(
                FormattableString.Invariant($"Height buffer length {heights.Length} does not match resolution {res}."),
                TerrainErrorCode.HeightmapSizeMismatch);
        }

        int iterations = Math.Clamp(options.Iterations, 1, 256);
        float strength = Math.Clamp(options.Strength, 0.01f, 0.9f);
        float cellSize = MathF.Max(descriptor.Width, descriptor.Length) / (res - 1);
        float talusRad = Math.Clamp(options.TalusAngleDeg, 5f, 80f) * (MathF.PI / 180f);
        float talus = (MathF.Tan(talusRad) * cellSize) / MathF.Max(descriptor.MaxHeight, 1e-4f);

        float[] src = ArrayPool<float>.Shared.Rent(len);
        float[] dst = ArrayPool<float>.Shared.Rent(len);
        try
        {
            heights.CopyTo(src);
            var parallelOpts = new ParallelOptions { CancellationToken = cancellationToken };

            for (int iter = 0; iter < iterations; iter++)
            {
                cancellationToken.ThrowIfCancellationRequested();
                // Copy border rows unchanged
                src.AsSpan(0, res).CopyTo(dst.AsSpan(0, res));
                src.AsSpan((res - 1) * res, res).CopyTo(dst.AsSpan((res - 1) * res, res));

                float[] readBuf = src;
                float[] writeBuf = dst;

                Parallel.For(1, res - 1, parallelOpts, z =>
                {
                    int row = z * res;
                    writeBuf[row] = readBuf[row];
                    writeBuf[row + res - 1] = readBuf[row + res - 1];

                    for (int x = 1; x < res - 1; x++)
                    {
                        int idx = row + x;
                        float h = readBuf[idx];

                        float dN = h - readBuf[idx - res];
                        float dS = h - readBuf[idx + res];
                        float dW = h - readBuf[idx - 1];
                        float dE = h - readBuf[idx + 1];

                        // Symmetric Jacobi flux: lose material to lower neighbors, gain from higher neighbors
                        float delta = 0f;
                        if (dN > talus) delta -= (dN - talus);
                        else if (-dN > talus) delta += (-dN - talus);

                        if (dS > talus) delta -= (dS - talus);
                        else if (-dS > talus) delta += (-dS - talus);

                        if (dW > talus) delta -= (dW - talus);
                        else if (-dW > talus) delta += (-dW - talus);

                        if (dE > talus) delta -= (dE - talus);
                        else if (-dE > talus) delta += (-dE - talus);

                        writeBuf[idx] = TerrainMath.Clamp01(h + (delta * (0.125f * strength)));
                    }
                });

                (src, dst) = (dst, src);
            }

            src.AsSpan(0, len).CopyTo(heights);
        }
        finally
        {
            ArrayPool<float>.Shared.Return(src);
            ArrayPool<float>.Shared.Return(dst);
        }
    }
}
