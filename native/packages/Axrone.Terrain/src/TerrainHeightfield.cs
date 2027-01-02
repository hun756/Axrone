namespace Axrone.Terrain;

/// <summary>
/// Plain heightfield collider source matching the terrain mesh layout. Heights stay
/// normalized while <see cref="ScaleY"/> carries the world height and
/// <see cref="ScaleX"/>/<see cref="ScaleZ"/> describe the world-space cell size,
/// mirroring the physics heightfield local-vertex convention (origin-centered grid).
/// </summary>
public sealed class TerrainHeightfieldSource
{
    /// <summary>Initializes a heightfield source.</summary>
    /// <param name="heights">Owned normalized height buffer.</param>
    /// <param name="width">Sample count along X.</param>
    /// <param name="depth">Sample count along Z.</param>
    /// <param name="scaleX">World-space cell size along X.</param>
    /// <param name="scaleY">World-space height multiplier.</param>
    /// <param name="scaleZ">World-space cell size along Z.</param>
    /// <param name="holes">Optional per-cell hole mask (<c>(width - 1) × (depth - 1)</c>).</param>
    public TerrainHeightfieldSource(
        float[] heights,
        int width,
        int depth,
        float scaleX,
        float scaleY,
        float scaleZ,
        byte[]? holes = null)
    {
        ArgumentNullException.ThrowIfNull(heights);
        Heights = heights;
        Width = width;
        Depth = depth;
        ScaleX = scaleX;
        ScaleY = scaleY;
        ScaleZ = scaleZ;
        Holes = holes;
    }

    /// <summary>Gets the owned normalized height buffer (row-major, <c>z * width + x</c>).</summary>
    public float[] Heights { get; }

    /// <summary>Gets the sample count along X.</summary>
    public int Width { get; }

    /// <summary>Gets the sample count along Z.</summary>
    public int Depth { get; }

    /// <summary>Gets the world-space cell size along X.</summary>
    public float ScaleX { get; }

    /// <summary>Gets the world-space height multiplier.</summary>
    public float ScaleY { get; }

    /// <summary>Gets the world-space cell size along Z.</summary>
    public float ScaleZ { get; }

    /// <summary>Gets the optional per-cell hole mask (non-zero = carved cave/hole).</summary>
    public byte[]? Holes { get; }

    /// <summary>Returns whether cell <c>(cellX, cellZ)</c> is solid (not a carved hole).</summary>
    public bool IsCellSolid(int cellX, int cellZ)
    {
        int cellsX = Width - 1;
        int cellsZ = Depth - 1;
        if (cellX < 0 || cellZ < 0 || cellX >= cellsX || cellZ >= cellsZ)
        {
            return false;
        }

        return Holes is null || Holes[(cellZ * cellsX) + cellX] == 0;
    }

    /// <summary>
    /// Samples exact triangle-barycentric collision Y height at terrain-local
    /// <c>(localX, localZ)</c>, returning <see langword="null"/> outside bounds or inside a hole.
    /// </summary>
    public float? SampleCollisionHeight(float localX, float localZ)
    {
        int cellsX = Width - 1;
        int cellsZ = Depth - 1;
        float worldW = cellsX * ScaleX;
        float worldL = cellsZ * ScaleZ;

        float fx = (localX + (worldW * 0.5f)) / ScaleX;
        float fz = (localZ + (worldL * 0.5f)) / ScaleZ;
        if (fx < 0f || fz < 0f || fx > cellsX || fz > cellsZ)
        {
            return null;
        }

        int cellX = Math.Min(cellsX - 1, (int)MathF.Floor(fx));
        int cellZ = Math.Min(cellsZ - 1, (int)MathF.Floor(fz));
        if (Holes is not null && Holes[(cellZ * cellsX) + cellX] != 0)
        {
            return null;
        }

        int x1 = Math.Min(cellsX, cellX + 1);
        int z1 = Math.Min(cellsZ, cellZ + 1);
        float tx = fx - cellX;
        float tz = fz - cellZ;

        float h00 = Heights[(cellZ * Width) + cellX];
        float h10 = Heights[(cellZ * Width) + x1];
        float h01 = Heights[(z1 * Width) + cellX];
        float h11 = Heights[(z1 * Width) + x1];

        float h = (tx + tz) <= 1f
            ? h00 + ((h10 - h00) * tx) + ((h01 - h00) * tz)
            : h11 + ((h01 - h11) * (1f - tx)) + ((h10 - h11) * (1f - tz));
        return h * ScaleY;
    }

    /// <summary>Updates heights (and optional holes) inside terrain-local brush circle in place.</summary>
    public int UpdateRegion(
        ReadOnlySpan<float> heights,
        float localX,
        float localZ,
        float radius,
        ReadOnlySpan<byte> holeMask = default)
    {
        if (heights.Length != Width * Depth)
        {
            throw new TerrainException("Height buffer length does not match heightfield dimensions.", TerrainErrorCode.HeightmapSizeMismatch);
        }

        int lastX = Width - 1;
        int lastZ = Depth - 1;
        float cx = (localX + (lastX * ScaleX * 0.5f)) / ScaleX;
        float cz = (localZ + (lastZ * ScaleZ * 0.5f)) / ScaleZ;
        int x0 = Math.Max(0, (int)MathF.Floor(cx - (radius / ScaleX)));
        int x1 = Math.Min(lastX, (int)MathF.Ceiling(cx + (radius / ScaleX)));
        int z0 = Math.Max(0, (int)MathF.Floor(cz - (radius / ScaleZ)));
        int z1 = Math.Min(lastZ, (int)MathF.Ceiling(cz + (radius / ScaleZ)));

        var updated = 0;
        for (var z = z0; z <= z1; z++)
        {
            int row = z * Width;
            for (var x = x0; x <= x1; x++)
            {
                Heights[row + x] = heights[row + x];
                updated++;
            }
        }

        if (Holes is not null && holeMask.Length == Holes.Length)
        {
            int cx1 = Math.Min(lastX - 1, x1);
            int cz1 = Math.Min(lastZ - 1, z1);
            for (var z = z0; z <= cz1; z++)
            {
                int row = z * lastX;
                for (var x = x0; x <= cx1; x++)
                {
                    Holes[row + x] = holeMask[row + x];
                }
            }
        }

        return updated;
    }
}
