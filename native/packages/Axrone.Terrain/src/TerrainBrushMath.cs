namespace Axrone.Terrain;

/// <summary>
/// Normalized 2D brush alpha stamp shapes shared by height sculpting, splat painting
/// and foliage density painting. Mirrors the web engine's <c>evaluateTerrainBrushShapeWeight</c>.
/// </summary>
public static class TerrainBrushMath
{
    /// <summary>Evaluates a normalized brush weight in <c>[0, 1]</c> at normalized stamp coordinates.</summary>
    /// <param name="nx">Offset from the brush center along X divided by the brush radius.</param>
    /// <param name="nz">Offset from the brush center along Z divided by the brush radius.</param>
    /// <param name="falloff">Falloff exponent; 1 is smoothstep.</param>
    /// <param name="shape">Alpha stamp shape.</param>
    /// <returns>Weight in <c>[0, 1]</c>, or zero outside the brush footprint.</returns>
    public static float EvaluateShapeWeight(
        float nx,
        float nz,
        float falloff,
        TerrainBrushShape shape = TerrainBrushShape.Smooth)
    {
        float radial = MathF.Sqrt((nx * nx) + (nz * nz));
        float box = MathF.Max(MathF.Abs(nx), MathF.Abs(nz));

        if (shape == TerrainBrushShape.Square)
        {
            if (box > 1f)
            {
                return 0f;
            }

            return MathF.Pow(TerrainMath.Smoothstep(1f - box), falloff);
        }

        if (radial > 1f)
        {
            return 0f;
        }

        switch (shape)
        {
            case TerrainBrushShape.Cone:
                return MathF.Pow(TerrainMath.Clamp01(1f - radial), MathF.Max(0.25f, falloff));

            case TerrainBrushShape.Plateau:
                return MathF.Pow(TerrainMath.Smoothstep(TerrainMath.Clamp01((1f - radial) * 3f)), falloff);

            case TerrainBrushShape.Ridged:
            {
                float baseWeight = MathF.Pow(TerrainMath.Smoothstep(1f - radial), falloff);
                float lobe = 1f - (MathF.Abs(MathF.Sin(MathF.Atan2(nz, nx) * 3f)) * 0.45f);
                return TerrainMath.Clamp01(baseWeight * lobe);
            }

            case TerrainBrushShape.Crater:
            {
                float ring = MathF.Sin(TerrainMath.Clamp01(radial) * MathF.PI);
                return TerrainMath.Clamp01(
                    ring * MathF.Pow(
                        TerrainMath.Smoothstep(1f - (radial * 0.92f)),
                        MathF.Max(0.3f, falloff * 0.6f)));
            }

            case TerrainBrushShape.Terrace:
            {
                float baseWeight = MathF.Pow(TerrainMath.Smoothstep(1f - radial), falloff);
                return TerrainMath.RoundHalfUp(baseWeight * 4f) * 0.25f;
            }

            case TerrainBrushShape.Erosion:
            {
                float baseWeight = MathF.Pow(TerrainMath.Smoothstep(1f - radial), falloff);
                float streak = 0.65f + (0.35f * MathF.Sin((nx * 14f) + (nz * 6f)));
                return TerrainMath.Clamp01(baseWeight * streak);
            }

            case TerrainBrushShape.Smooth:
            default:
                return MathF.Pow(TerrainMath.Smoothstep(1f - radial), falloff);
        }
    }
}
