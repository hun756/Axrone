namespace Axrone.Terrain;

/// <summary>
/// Sparse per-cell Terrain Hole visibility mask and compact <c>athl1:</c>
/// bit-packed Base64 codec (8 cells/byte), byte-for-byte compatible with web.
/// </summary>
public static class TerrainHoles
{
    private const string Prefix = "athl1:";

    /// <summary>Creates an all-solid cell hole mask for <c>(resolution - 1)²</c> cells.</summary>
    public static byte[] CreateMask(int resolution)
    {
        TerrainLimits.AssertResolution(resolution);
        int cells = resolution - 1;
        return new byte[cells * cells];
    }

    /// <summary>Returns whether the value starts with the <c>athl1:</c> hole prefix.</summary>
    public static bool IsPayload(string? value) =>
        value is not null && value.StartsWith(Prefix, StringComparison.Ordinal);

    /// <summary>Bit-packs a cell hole mask (8 cells/byte). Returns empty string when all solid.</summary>
    public static string Encode(ReadOnlySpan<byte> holes)
    {
        var any = false;
        for (var i = 0; i < holes.Length; i++)
        {
            if (holes[i] != 0)
            {
                any = true;
                break;
            }
        }

        if (!any)
        {
            return string.Empty;
        }

        var packed = new byte[(holes.Length + 7) / 8];
        for (var i = 0; i < holes.Length; i++)
        {
            if (holes[i] != 0)
            {
                packed[i >> 3] |= (byte)(1 << (i & 7));
            }
        }

        return string.Concat(Prefix, Base64Helper.Encode(packed));
    }

    /// <summary>Decodes an <c>athl1:</c> bit-packed hole mask into per-cell bytes.</summary>
    public static byte[] Decode(string value, int resolution)
    {
        TerrainLimits.AssertResolution(resolution);
        if (string.IsNullOrEmpty(value))
        {
            return CreateMask(resolution);
        }

        if (!IsPayload(value))
        {
            throw new TerrainException(
                "Hole mask payload is missing expected athl1: prefix.",
                TerrainErrorCode.SourceDecodeFailed);
        }

        int cells = resolution - 1;
        int totalCells = cells * cells;
        int expectedBytes = (totalCells + 7) / 8;
        byte[] packed = Base64Helper.Decode(value[Prefix.Length..]);
        if (packed.Length != expectedBytes)
        {
            throw new TerrainException(
                FormattableString.Invariant($"Hole mask byte length {packed.Length} does not match expected {expectedBytes}."),
                TerrainErrorCode.HeightmapSizeMismatch);
        }

        var holes = new byte[totalCells];
        for (var i = 0; i < totalCells; i++)
        {
            holes[i] = (byte)((packed[i >> 3] >> (i & 7)) & 1);
        }

        return holes;
    }

    /// <summary>Cuts (<c>erase=false</c>) or restores (<c>erase=true</c>) holes within brush radius.</summary>
    public static bool ApplyBrushStamp(
        Span<byte> holes,
        TerrainDescriptor descriptor,
        TerrainBrushOptions brush,
        float localX,
        float localZ,
        bool erase = false)
    {
        descriptor.Validate();
        brush.Validate();
        int cells = descriptor.Resolution - 1;
        if (holes.Length != cells * cells)
        {
            throw new TerrainException(
                FormattableString.Invariant($"Hole mask length {holes.Length} does not match {cells * cells} cells."),
                TerrainErrorCode.HeightmapSizeMismatch);
        }

        float cellW = descriptor.Width / cells;
        float cellL = descriptor.Length / cells;
        float radiusSq = brush.Radius * brush.Radius;
        byte targetVal = erase ? (byte)0 : (byte)1;
        var changed = false;

        float cx = (localX + (descriptor.Width * 0.5f)) / cellW;
        float cz = (localZ + (descriptor.Length * 0.5f)) / cellL;
        int rx = (int)MathF.Ceiling(brush.Radius / cellW);
        int rz = (int)MathF.Ceiling(brush.Radius / cellL);

        int minX = Math.Max(0, (int)MathF.Floor(cx - rx));
        int maxX = Math.Min(cells - 1, (int)MathF.Ceiling(cx + rx));
        int minZ = Math.Max(0, (int)MathF.Floor(cz - rz));
        int maxZ = Math.Min(cells - 1, (int)MathF.Ceiling(cz + rz));

        for (var z = minZ; z <= maxZ; z++)
        {
            float wz = (((z + 0.5f) / cells) - 0.5f) * descriptor.Length;
            float dz = wz - localZ;
            for (var x = minX; x <= maxX; x++)
            {
                float wx = (((x + 0.5f) / cells) - 0.5f) * descriptor.Width;
                float dx = wx - localX;
                if ((dx * dx) + (dz * dz) > radiusSq)
                {
                    continue;
                }

                int idx = (z * cells) + x;
                if (holes[idx] != targetVal)
                {
                    holes[idx] = targetVal;
                    changed = true;
                }
            }
        }

        return changed;
    }
}
