namespace Axrone.Simd;

using System.Runtime.Intrinsics.Arm;
using System.Runtime.Intrinsics.X86;

/// <summary>
/// Column kernels operating on raw spans. The <see cref="float"/> kernels use
/// SSE2 (x86/x64) or NEON (little-endian ARM64) with a scalar tail; every other
/// element type goes through a generic byte-copy path.
/// </summary>
internal static class SimdColumnKernels
{
    /// <summary>Element-wise copy; lengths must match exactly.</summary>
    internal static unsafe void Copy<T>(ReadOnlySpan<T> source, Span<T> destination) where T : unmanaged
    {
        if (source.Length != destination.Length)
            SoaThrowHelper.ThrowArgument(nameof(destination), "Source and destination columns must have identical lengths.");
        if (source.IsEmpty)
            return;

        long byteCount = checked((long)source.Length * Unsafe.SizeOf<T>());
        ReadOnlySpan<byte> sourceBytes = MemoryMarshal.Cast<T, byte>(source);
        Span<byte> destinationBytes = MemoryMarshal.Cast<T, byte>(destination);
        SoaSlabSubstrate.CopyBlock(
            (void*)Unsafe.AsPointer(ref MemoryMarshal.GetReference(destinationBytes)),
            (void*)Unsafe.AsPointer(ref MemoryMarshal.GetReference(sourceBytes)),
            byteCount);
    }

    /// <summary>Zeroes a column.</summary>
    internal static void Zero<T>(Span<T> column) where T : unmanaged
        => column.Clear();

    /// <summary><c>destination[i] += source[i]</c> for every row; lengths must match exactly.</summary>
    internal static void AddInPlace(Span<float> destination, ReadOnlySpan<float> source)
    {
        if (destination.Length != source.Length)
            SoaThrowHelper.ThrowArgument(nameof(source), "Source and destination columns must have identical lengths.");
        int length = destination.Length;
        if (length == 0)
            return;

        ref float dst0 = ref MemoryMarshal.GetReference(destination);
        ref float src0 = ref MemoryMarshal.GetReference(source);
        int i = 0;

#if X86
        if (Sse2.IsSupported)
        {
            while (i + 4 <= length)
            {
                Vector128<float> d = Sse2.LoadVector128(ref Unsafe.Add(ref dst0, i));
                Vector128<float> s = Sse2.LoadVector128(ref Unsafe.Add(ref src0, i));
                Sse2.Store(ref Unsafe.Add(ref dst0, i), Sse2.Add(d, s));
                i += 4;
            }
        }
#endif
#if ARM64
        if (AdvSimd.IsSupported)
        {
            while (i + 4 <= length)
            {
                Vector128<float> d = AdvSimd.LoadVector128(ref Unsafe.Add(ref dst0, i));
                Vector128<float> s = AdvSimd.LoadVector128(ref Unsafe.Add(ref src0, i));
                AdvSimd.Store(ref Unsafe.Add(ref dst0, i), AdvSimd.Add(d, s));
                i += 4;
            }
        }
#endif
        for (; i < length; i++)
            Unsafe.Add(ref dst0, i) += Unsafe.Add(ref src0, i);
    }

    /// <summary><c>column[i] *= scale</c> for every row.</summary>
    internal static void ScaleInPlace(Span<float> column, float scale)
    {
        int length = column.Length;
        if (length == 0)
            return;

        ref float c0 = ref MemoryMarshal.GetReference(column);
        Vector128<float> k = Vector128.Create(scale);
        int i = 0;

#if X86
        if (Sse2.IsSupported)
        {
            while (i + 4 <= length)
            {
                Vector128<float> v = Sse2.LoadVector128(ref Unsafe.Add(ref c0, i));
                Sse2.Store(ref Unsafe.Add(ref c0, i), Sse2.Multiply(v, k));
                i += 4;
            }
        }
#endif
#if ARM64
        if (AdvSimd.IsSupported)
        {
            while (i + 4 <= length)
            {
                Vector128<float> v = AdvSimd.LoadVector128(ref Unsafe.Add(ref c0, i));
                AdvSimd.Store(ref Unsafe.Add(ref c0, i), AdvSimd.Multiply(v, k));
                i += 4;
            }
        }
#endif
        for (; i < length; i++)
            Unsafe.Add(ref c0, i) *= scale;
    }

    /// <summary>Assigns <paramref name="value"/> to every row.</summary>
    internal static void Fill(Span<float> column, float value)
    {
        int length = column.Length;
        if (length == 0)
            return;

        ref float c0 = ref MemoryMarshal.GetReference(column);
        Vector128<float> k = Vector128.Create(value);
        int i = 0;

#if X86
        if (Sse2.IsSupported)
        {
            while (i + 4 <= length)
            {
                Sse2.Store(ref Unsafe.Add(ref c0, i), k);
                i += 4;
            }
        }
#endif
#if ARM64
        if (AdvSimd.IsSupported)
        {
            while (i + 4 <= length)
            {
                AdvSimd.Store(ref Unsafe.Add(ref c0, i), k);
                i += 4;
            }
        }
#endif
        for (; i < length; i++)
            Unsafe.Add(ref c0, i) = value;
    }
}
