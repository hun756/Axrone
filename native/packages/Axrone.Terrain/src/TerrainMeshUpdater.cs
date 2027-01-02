using System.Numerics;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;

namespace Axrone.Terrain;

/// <summary>Dirty vertex bounds and contiguous float upload slice for GPU <c>bufferSubData</c>.</summary>
/// <param name="MinX">Inclusive minimum vertex X updated (includes 1-vertex normal halo).</param>
/// <param name="MaxX">Inclusive maximum vertex X updated.</param>
/// <param name="MinZ">Inclusive minimum vertex Z updated.</param>
/// <param name="MaxZ">Inclusive maximum vertex Z updated.</param>
/// <param name="StartFloat">Starting float offset into <see cref="TerrainMeshData.Positions"/> / <see cref="TerrainMeshData.Normals"/>.</param>
/// <param name="FloatCount">Contiguous float count covering the updated row band.</param>
public readonly record struct TerrainMeshRegionRange(
    int MinX,
    int MaxX,
    int MinZ,
    int MaxZ,
    int StartFloat,
    int FloatCount);

/// <summary>
/// Hardware SIMD (<see cref="Vector{T}"/>) + bounds-check-free incremental terrain
/// mesh evaluator. Updates vertex Y heights and central-difference normals only
/// inside the touched region (plus 1-vertex normal halo) with zero heap allocations.
/// </summary>
public static class TerrainMeshUpdater
{
    /// <summary>Builds a complete origin-centered <see cref="TerrainMeshData"/> using the SIMD updater.</summary>
    public static TerrainMeshData Build(ReadOnlySpan<float> heights, TerrainDescriptor descriptor)
    {
        descriptor.Validate();
        int n = descriptor.Resolution;
        int vertexCount = n * n;
        int cells = n - 1;
        var positions = new float[vertexCount * 3];
        var normals = new float[vertexCount * 3];
        var uvs = new float[vertexCount * 2];
        var indices = new uint[cells * cells * 6];

        for (int z = 0; z < n; z++)
        {
            float v = z / (float)cells;
            float wz = (v - 0.5f) * descriptor.Length;
            for (int x = 0; x < n; x++)
            {
                float u = x / (float)cells;
                int idx = (z * n) + x;
                positions[idx * 3] = (u - 0.5f) * descriptor.Width;
                positions[(idx * 3) + 2] = wz;
                uvs[idx * 2] = u;
                uvs[(idx * 2) + 1] = v;
            }
        }

        int off = 0;
        for (int z = 0; z < cells; z++)
        {
            for (int x = 0; x < cells; x++)
            {
                uint tl = (uint)((z * n) + x);
                uint tr = tl + 1;
                uint bl = tl + (uint)n;
                uint br = bl + 1;
                indices[off++] = tl;
                indices[off++] = bl;
                indices[off++] = tr;
                indices[off++] = tr;
                indices[off++] = bl;
                indices[off++] = br;
            }
        }

        var mesh = new TerrainMeshData(positions, normals, uvs, indices);
        UpdateRegion(mesh, heights, descriptor, 0, cells, 0, cells);
        return mesh;
    }

    /// <summary>Incrementally updates the mesh region covered by a world-space brush circle.</summary>
    public static TerrainMeshRegionRange UpdateRegion(
        TerrainMeshData mesh,
        ReadOnlySpan<float> heights,
        TerrainDescriptor descriptor,
        float localX,
        float localZ,
        float radius)
    {
        ArgumentNullException.ThrowIfNull(mesh);
        descriptor.Validate();

        int n = descriptor.Resolution;
        int last = n - 1;
        float stepX = descriptor.Width / last;
        float stepZ = descriptor.Length / last;
        float cx = (localX + (descriptor.Width * 0.5f)) / stepX;
        float cz = (localZ + (descriptor.Length * 0.5f)) / stepZ;

        int minX = Math.Max(0, (int)MathF.Floor(cx - (radius / stepX)));
        int maxX = Math.Min(last, (int)MathF.Ceiling(cx + (radius / stepX)));
        int minZ = Math.Max(0, (int)MathF.Floor(cz - (radius / stepZ)));
        int maxZ = Math.Min(last, (int)MathF.Ceiling(cz + (radius / stepZ)));

        return UpdateRegion(mesh, heights, descriptor, minX, maxX, minZ, maxZ);
    }

    /// <summary>Incrementally updates the mesh inside grid box <c>[minX..maxX, minZ..maxZ]</c> (+1-vertex normal halo).</summary>
    public static TerrainMeshRegionRange UpdateRegion(
        TerrainMeshData mesh,
        ReadOnlySpan<float> heights,
        TerrainDescriptor descriptor,
        int minX,
        int maxX,
        int minZ,
        int maxZ)
    {
        ArgumentNullException.ThrowIfNull(mesh);
        descriptor.Validate();

        int n = descriptor.Resolution;
        int expected = n * n;
        if (heights.Length != expected || mesh.VertexCount != expected)
        {
            throw new TerrainException(
                FormattableString.Invariant($"Height/mesh size mismatch for resolution {n}."),
                TerrainErrorCode.HeightmapSizeMismatch);
        }

        int last = n - 1;
        int x0 = Math.Clamp(minX - 1, 0, last);
        int x1 = Math.Clamp(maxX + 1, 0, last);
        int z0 = Math.Clamp(minZ - 1, 0, last);
        int z1 = Math.Clamp(maxZ + 1, 0, last);

        float maxH = descriptor.MaxHeight;
        float stepX = descriptor.Width / last;
        float stepZ = descriptor.Length / last;
        float invTwoStepX = maxH / (2f * stepX);
        float invTwoStepZ = maxH / (2f * stepZ);

        ref float hRef = ref MemoryMarshal.GetReference(heights);
        ref float pRef = ref MemoryMarshal.GetArrayDataReference(mesh.Positions);
        ref float nRef = ref MemoryMarshal.GetArrayDataReference(mesh.Normals);

        int simdWidth = Vector<float>.Count;
        var vMaxH = new Vector<float>(maxH);
        var vInvTwoX = new Vector<float>(invTwoStepX);
        var vInvTwoZ = new Vector<float>(invTwoStepZ);
        var vOne = Vector<float>.One;
        var vEps = new Vector<float>(1e-6f);

        for (int z = z0; z <= z1; z++)
        {
            int nearZ = z > 0 ? z - 1 : 0;
            int farZ = z < last ? z + 1 : last;
            int row = z * n;
            int nearRow = nearZ * n;
            int farRow = farZ * n;

            // Interior SIMD fast-path when away from top/bottom Z boundary
            bool interiorZ = z > 0 && z < last;
            int x = x0;

            if (interiorZ && x == 0)
            {
                UpdateScalarVertex(ref hRef, ref pRef, ref nRef, n, last, maxH, stepX, stepZ, 0, z, nearRow, farRow);
                x = 1;
            }

            if (interiorZ && Vector.IsHardwareAccelerated)
            {
                int simdEnd = Math.Min(x1, last - 1) - simdWidth + 1;
                while (x <= simdEnd)
                {
                    var vCur = Unsafe.ReadUnaligned<Vector<float>>(ref Unsafe.As<float, byte>(ref Unsafe.Add(ref hRef, row + x)));
                    var vLeft = Unsafe.ReadUnaligned<Vector<float>>(ref Unsafe.As<float, byte>(ref Unsafe.Add(ref hRef, row + x - 1)));
                    var vRight = Unsafe.ReadUnaligned<Vector<float>>(ref Unsafe.As<float, byte>(ref Unsafe.Add(ref hRef, row + x + 1)));
                    var vNear = Unsafe.ReadUnaligned<Vector<float>>(ref Unsafe.As<float, byte>(ref Unsafe.Add(ref hRef, nearRow + x)));
                    var vFar = Unsafe.ReadUnaligned<Vector<float>>(ref Unsafe.As<float, byte>(ref Unsafe.Add(ref hRef, farRow + x)));

                    Vector<float> vY = vCur * vMaxH;
                    Vector<float> vSx = (vRight - vLeft) * vInvTwoX;
                    Vector<float> vSz = (vFar - vNear) * vInvTwoZ;
                    Vector<float> vLen = Vector.Max(Vector.SquareRoot((vSx * vSx) + vOne + (vSz * vSz)), vEps);
                    Vector<float> vInv = vOne / vLen;
                    Vector<float> vNx = -vSx * vInv;
                    Vector<float> vNz = -vSz * vInv;

                    int baseOff = (row + x) * 3;
                    for (int lane = 0; lane < simdWidth; lane++)
                    {
                        int off = baseOff + (lane * 3);
                        Unsafe.Add(ref pRef, off + 1) = vY[lane];
                        Unsafe.Add(ref nRef, off) = vNx[lane];
                        Unsafe.Add(ref nRef, off + 1) = vInv[lane];
                        Unsafe.Add(ref nRef, off + 2) = vNz[lane];
                    }

                    x += simdWidth;
                }
            }

            while (x <= x1)
            {
                UpdateScalarVertex(ref hRef, ref pRef, ref nRef, n, last, maxH, stepX, stepZ, x, z, nearRow, farRow);
                x++;
            }
        }

        int start = ((z0 * n) + x0) * 3;
        int count = (((z1 * n) + x1 + 1) * 3) - start;
        return new TerrainMeshRegionRange(x0, x1, z0, z1, start, count);
    }

    [MethodImpl(MethodImplOptions.AggressiveInlining)]
    private static void UpdateScalarVertex(
        ref float hRef,
        ref float pRef,
        ref float nRef,
        int n,
        int last,
        float maxH,
        float stepX,
        float stepZ,
        int x,
        int z,
        int nearRow,
        int farRow)
    {
        int row = z * n;
        int leftX = x > 0 ? x - 1 : 0;
        int rightX = x < last ? x + 1 : last;
        int nearZ = z > 0 ? z - 1 : 0;
        int farZ = z < last ? z + 1 : last;

        int off = (row + x) * 3;
        Unsafe.Add(ref pRef, off + 1) = Unsafe.Add(ref hRef, row + x) * maxH;

        float sx = ((Unsafe.Add(ref hRef, row + rightX) - Unsafe.Add(ref hRef, row + leftX)) * maxH) / ((rightX - leftX) * stepX);
        float sz = ((Unsafe.Add(ref hRef, farRow + x) - Unsafe.Add(ref hRef, nearRow + x)) * maxH) / ((farZ - nearZ) * stepZ);
        float inv = 1f / MathF.Max(MathF.Sqrt((sx * sx) + 1f + (sz * sz)), 1e-6f);

        Unsafe.Add(ref nRef, off) = -sx * inv;
        Unsafe.Add(ref nRef, off + 1) = inv;
        Unsafe.Add(ref nRef, off + 2) = -sz * inv;
    }
}
