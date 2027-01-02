namespace Axrone.Terrain;

/// <summary>Normalized <c>[0, 1]</c> control point for a <see cref="ShaperCorridor"/> polyline.</summary>
/// <param name="U">Normalized coordinate along terrain width.</param>
/// <param name="V">Normalized coordinate along terrain length.</param>
public readonly record struct CorridorControlPoint(float U, float V);

/// <summary>Configuration for <see cref="ShaperCorridor.ApplyCarve"/>.</summary>
public sealed class CorridorCarveOptions
{
    /// <summary>Gets the ordered polyline control points (minimum 2).</summary>
    public IReadOnlyList<CorridorControlPoint> Points { get; init; } = [];

    /// <summary>Gets the world-space half-width of the flat roadbed or riverbed.</summary>
    public float HalfWidth { get; init; } = 4f;

    /// <summary>Gets the world-space bank feathering width outside <see cref="HalfWidth"/>.</summary>
    public float Feather { get; init; } = 5f;

    /// <summary>Gets the vertical offset in normalized height units (<c>0</c> = road, <c>&lt; 0</c> = river trench).</summary>
    public float DepthOffset { get; init; }

    /// <summary>Gets the optional SurfaceMix splat layer index (<c>0..3</c>), or <c>-1</c> to skip splat painting.</summary>
    public int PaintLayerIndex { get; init; } = -1;

    /// <summary>Gets the optional RGBA splat buffer to paint along the corridor.</summary>
    public byte[]? Splat { get; init; }

    /// <summary>Gets the splat resolution (64, 128, or 256) when <see cref="Splat"/> is provided.</summary>
    public int SplatResolution { get; init; }
}

/// <summary>
/// Spline Road &amp; River Corridor carving (<c>ShaperCorridor</c>) matching the
/// web engine implementation.
/// </summary>
public static class ShaperCorridor
{
    /// <summary>
    /// Grades or carves a road/river corridor into <paramref name="heights"/> in place
    /// and optionally paints the matching strip into <see cref="CorridorCarveOptions.Splat"/>.
    /// </summary>
    /// <param name="heights">Normalized <c>[0, 1]</c> height buffer of length <c>resolution²</c>.</param>
    /// <param name="descriptor">Terrain descriptor.</param>
    /// <param name="options">Corridor carve parameters.</param>
    /// <returns>The number of heightmap vertices modified.</returns>
    public static int ApplyCarve(Span<float> heights, TerrainDescriptor descriptor, CorridorCarveOptions options)
    {
        ArgumentNullException.ThrowIfNull(options);
        descriptor.Validate();

        int resolution = descriptor.Resolution;
        int expectedLength = resolution * resolution;
        if (heights.Length != expectedLength)
        {
            throw new TerrainException(
                FormattableString.Invariant(
                    $"Height buffer length {heights.Length} does not match resolution {resolution}."),
                TerrainErrorCode.HeightmapSizeMismatch);
        }

        if (options.Points.Count < 2)
        {
            return 0;
        }

        float halfWidth = MathF.Max(0.5f, options.HalfWidth);
        float feather = MathF.Max(0.5f, options.Feather);
        float totalRadius = halfWidth + feather;
        float depthOffset = options.DepthOffset;

        var worldPts = new (float X, float Z, float H)[options.Points.Count];
        for (var i = 0; i < options.Points.Count; i++)
        {
            CorridorControlPoint p = options.Points[i];
            float wx = (TerrainMath.Clamp01(p.U) - 0.5f) * descriptor.Width;
            float wz = (TerrainMath.Clamp01(p.V) - 0.5f) * descriptor.Length;
            float wh = TerrainMath.Clamp01(SampleBilinear(heights, resolution, p.U, p.V) + depthOffset);
            worldPts[i] = (wx, wz, wh);
        }

        var modified = 0;
        int last = resolution - 1;

        for (var z = 0; z < resolution; z++)
        {
            float wz = ((z / (float)last) - 0.5f) * descriptor.Length;
            for (var x = 0; x < resolution; x++)
            {
                float wx = ((x / (float)last) - 0.5f) * descriptor.Width;
                (float dist, float targetH) = ClosestOnPolyline(worldPts, wx, wz);
                if (dist >= totalRadius)
                {
                    continue;
                }

                float mask = dist <= halfWidth ? 1f : 1f - Smoothstep(halfWidth, totalRadius, dist);
                int idx = (z * resolution) + x;
                heights[idx] = TerrainMath.Clamp01(heights[idx] + ((targetH - heights[idx]) * mask));
                modified++;
            }
        }

        if (options.Splat is not null &&
            options.SplatResolution > 0 &&
            options.PaintLayerIndex >= 0 &&
            options.PaintLayerIndex < TerrainLimits.MaxLayers)
        {
            TerrainLimits.AssertSplatResolution(options.SplatResolution);
            int sRes = options.SplatResolution;
            int expectedSplatBytes = sRes * sRes * 4;
            if (options.Splat.Length != expectedSplatBytes)
            {
                throw new TerrainException(
                    FormattableString.Invariant(
                        $"Splat buffer length {options.Splat.Length} does not match resolution {sRes}."),
                    TerrainErrorCode.ValidationFailed);
            }

            int sLast = sRes - 1;
            int ch = options.PaintLayerIndex;
            byte[] splat = options.Splat;

            for (var z = 0; z < sRes; z++)
            {
                float wz = ((z / (float)sLast) - 0.5f) * descriptor.Length;
                for (var x = 0; x < sRes; x++)
                {
                    float wx = ((x / (float)sLast) - 0.5f) * descriptor.Width;
                    (float dist, _) = ClosestOnPolyline(worldPts, wx, wz);
                    if (dist >= totalRadius)
                    {
                        continue;
                    }

                    float mask = dist <= halfWidth ? 1f : 1f - Smoothstep(halfWidth, totalRadius, dist);
                    int off = ((z * sRes) + x) * 4;
                    int current = splat[off + ch];
                    int targetWeight = (int)MathF.Round(current + ((255 - current) * mask));
                    int remain = 255 - targetWeight;

                    var otherSum = 0;
                    for (var c = 0; c < 4; c++)
                    {
                        if (c != ch)
                        {
                            otherSum += splat[off + c];
                        }
                    }

                    for (var c = 0; c < 4; c++)
                    {
                        if (c == ch)
                        {
                            splat[off + c] = (byte)Math.Clamp(targetWeight, 0, 255);
                        }
                        else if (otherSum > 0)
                        {
                            splat[off + c] = (byte)Math.Clamp((int)MathF.Round((splat[off + c] / (float)otherSum) * remain), 0, 255);
                        }
                        else
                        {
                            splat[off + c] = 0;
                        }
                    }
                }
            }
        }

        return modified;
    }

    private static (float Dist, float TargetH) ClosestOnPolyline(
        ReadOnlySpan<(float X, float Z, float H)> pts,
        float wx,
        float wz)
    {
        float bestDistSq = float.PositiveInfinity;
        float bestH = 0f;

        for (var i = 0; i < pts.Length - 1; i++)
        {
            (float ax, float az, float ah) = pts[i];
            (float bx, float bz, float bh) = pts[i + 1];
            float abX = bx - ax;
            float abZ = bz - az;
            float abLenSq = (abX * abX) + (abZ * abZ);
            float t = abLenSq > 1e-6f
                ? TerrainMath.Clamp01((((wx - ax) * abX) + ((wz - az) * abZ)) / abLenSq)
                : 0f;
            float px = ax + (abX * t);
            float pz = az + (abZ * t);
            float dx = wx - px;
            float dz = wz - pz;
            float distSq = (dx * dx) + (dz * dz);
            if (distSq < bestDistSq)
            {
                bestDistSq = distSq;
                bestH = ah + ((bh - ah) * t);
            }
        }

        return (MathF.Sqrt(bestDistSq), bestH);
    }

    private static float SampleBilinear(ReadOnlySpan<float> heights, int res, float u, float v)
    {
        float fx = TerrainMath.Clamp01(u) * (res - 1);
        float fz = TerrainMath.Clamp01(v) * (res - 1);
        int x0 = (int)MathF.Floor(fx);
        int z0 = (int)MathF.Floor(fz);
        int x1 = Math.Min(res - 1, x0 + 1);
        int z1 = Math.Min(res - 1, z0 + 1);
        float tx = fx - x0;
        float tz = fz - z0;
        float a = (heights[(z0 * res) + x0] * (1f - tx)) + (heights[(z0 * res) + x1] * tx);
        float b = (heights[(z1 * res) + x0] * (1f - tx)) + (heights[(z1 * res) + x1] * tx);
        return (a * (1f - tz)) + (b * tz);
    }

    private static float Smoothstep(float edge0, float edge1, float x)
    {
        float t = TerrainMath.Clamp01((x - edge0) / MathF.Max(edge1 - edge0, 1e-6f));
        return t * t * (3f - (2f * t));
    }
}
