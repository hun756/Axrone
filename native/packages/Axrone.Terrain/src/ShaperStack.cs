namespace Axrone.Terrain;

/// <summary>Blend mode for composing non-destructive <see cref="ShaperStackEvaluator"/> operations.</summary>
public enum ShaperBlendMode
{
    /// <summary>Adds the operation output onto the running height value.</summary>
    Add,

    /// <summary>Replaces the running height value weighted by opacity.</summary>
    Set,

    /// <summary>Takes the minimum of the running value and operation output.</summary>
    Min,

    /// <summary>Takes the maximum of the running value and operation output.</summary>
    Max,
}

/// <summary>Base contract for non-destructive terrain shaping operations.</summary>
public abstract record ShaperOp
{
    /// <summary>Gets the stable operation identifier.</summary>
    public string Id { get; init; } = string.Empty;

    /// <summary>Gets whether this operation participates in evaluation.</summary>
    public bool Enabled { get; init; } = true;

    /// <summary>Gets the blend opacity in <c>[0, 1]</c>.</summary>
    public float Opacity { get; init; } = 1f;

    /// <summary>Gets the blend mode.</summary>
    public ShaperBlendMode Blend { get; init; } = ShaperBlendMode.Add;
}

/// <summary>Deterministic procedural noise layer operation.</summary>
public sealed record ShaperNoiseOp : ShaperOp
{
    /// <summary>Gets the noise generator options.</summary>
    public TerrainNoiseOptions Noise { get; init; } = new();
}

/// <summary>Radial hill/crater stamp operation.</summary>
public sealed record ShaperRadialStampOp : ShaperOp
{
    /// <summary>Gets the normalized U center in <c>[0, 1]</c>.</summary>
    public float U { get; init; } = 0.5f;

    /// <summary>Gets the normalized V center in <c>[0, 1]</c>.</summary>
    public float V { get; init; } = 0.5f;

    /// <summary>Gets the world-space brush radius.</summary>
    public float Radius { get; init; } = 20f;

    /// <summary>Gets the target or delta height in <c>[-1, 1]</c>.</summary>
    public float Height { get; init; } = 0.25f;

    /// <summary>Gets the falloff exponent (1 = linear fade).</summary>
    public float Falloff { get; init; } = 1f;
}

/// <summary>Rectangular flatten pad operation with smoothstep feathering.</summary>
public sealed record ShaperFlattenPadOp : ShaperOp
{
    /// <summary>Gets the normalized U center in <c>[0, 1]</c>.</summary>
    public float U { get; init; } = 0.5f;

    /// <summary>Gets the normalized V center in <c>[0, 1]</c>.</summary>
    public float V { get; init; } = 0.5f;

    /// <summary>Gets the normalized half width along U.</summary>
    public float HalfWidthU { get; init; } = 0.05f;

    /// <summary>Gets the normalized half length along V.</summary>
    public float HalfLengthV { get; init; } = 0.05f;

    /// <summary>Gets the normalized feather distance outside the pad.</summary>
    public float Feather { get; init; } = 0.04f;

    /// <summary>Gets the target normalized height in <c>[0, 1]</c>.</summary>
    public float TargetHeight { get; init; } = 0.25f;
}

/// <summary>
/// Non-destructive, deterministic operation journal matching TypeScript
/// <c>ShaperStackDocument</c>. Evaluates identically at any supported resolution.
/// </summary>
public sealed class ShaperStackDocument
{
    /// <summary>Canonical format identifier.</summary>
    public const string FormatId = "axrone.worldfield/shaper";

    /// <summary>Current schema version.</summary>
    public const int CurrentVersion = 1;

    /// <summary>Gets the format identifier.</summary>
    public string Format { get; init; } = FormatId;

    /// <summary>Gets the schema version.</summary>
    public int Version { get; init; } = CurrentVersion;

    /// <summary>Gets the base normalized height before operations apply.</summary>
    public float BaseHeight { get; init; }

    /// <summary>Gets the ordered list of shaping operations.</summary>
    public IReadOnlyList<ShaperOp> Ops { get; init; } = [];
}

/// <summary>Evaluator for <see cref="ShaperStackDocument"/> matching the web engine.</summary>
public static class ShaperStackEvaluator
{
    /// <summary>Evaluates a shaping stack into a <see cref="TerrainHeightmap"/>.</summary>
    /// <param name="stack">Non-destructive operation stack.</param>
    /// <param name="descriptor">Target terrain descriptor and resolution.</param>
    /// <returns>The evaluated heightmap.</returns>
    public static TerrainHeightmap Evaluate(ShaperStackDocument stack, TerrainDescriptor descriptor)
    {
        ArgumentNullException.ThrowIfNull(stack);
        descriptor.Validate();

        int resolution = descriptor.Resolution;
        var heights = new float[resolution * resolution];
        Array.Fill(heights, TerrainMath.Clamp01(stack.BaseHeight));

        int lastIndex = resolution - 1;
        float worldMaxDim = MathF.Max(MathF.Max(descriptor.Width, descriptor.Length), 1f);

        for (var opIndex = 0; opIndex < stack.Ops.Count; opIndex++)
        {
            ShaperOp op = stack.Ops[opIndex];
            if (!op.Enabled || op.Opacity <= 0f)
            {
                continue;
            }

            switch (op)
            {
                case ShaperNoiseOp noiseOp:
                {
                    TerrainHeightmap generated = TerrainNoiseGenerator.Generate(descriptor, noiseOp.Noise);
                    ReadOnlySpan<float> samples = generated.Heights;
                    for (var i = 0; i < heights.Length; i++)
                    {
                        heights[i] = BlendValue(heights[i], samples[i], noiseOp.Opacity, noiseOp.Blend);
                    }
                    break;
                }
                case ShaperRadialStampOp radialOp:
                {
                    float radiusNorm = MathF.Max(radialOp.Radius / worldMaxDim, 1e-4f);
                    float falloff = MathF.Max(radialOp.Falloff, 0.1f);
                    for (var z = 0; z < resolution; z++)
                    {
                        float v = z / (float)lastIndex;
                        float dv = v - radialOp.V;
                        for (var x = 0; x < resolution; x++)
                        {
                            float u = x / (float)lastIndex;
                            float du = u - radialOp.U;
                            float dist = MathF.Sqrt((du * du) + (dv * dv));
                            if (dist >= radiusNorm)
                            {
                                continue;
                            }

                            float t = MathF.Pow(1f - (dist / radiusNorm), falloff);
                            int idx = (z * resolution) + x;
                            heights[idx] = BlendValue(heights[idx], radialOp.Height, radialOp.Opacity * t, radialOp.Blend);
                        }
                    }
                    break;
                }
                case ShaperFlattenPadOp padOp:
                {
                    float feather = MathF.Max(padOp.Feather, 1e-4f);
                    float target = TerrainMath.Clamp01(padOp.TargetHeight);
                    for (var z = 0; z < resolution; z++)
                    {
                        float v = z / (float)lastIndex;
                        float dz = MathF.Max(MathF.Abs(v - padOp.V) - padOp.HalfLengthV, 0f);
                        for (var x = 0; x < resolution; x++)
                        {
                            float u = x / (float)lastIndex;
                            float dx = MathF.Max(MathF.Abs(u - padOp.U) - padOp.HalfWidthU, 0f);
                            float dist = MathF.Sqrt((dx * dx) + (dz * dz));
                            if (dist >= feather)
                            {
                                continue;
                            }

                            float mask = 1f - Smoothstep(0f, feather, dist);
                            int idx = (z * resolution) + x;
                            heights[idx] = BlendValue(heights[idx], target, padOp.Opacity * mask, padOp.Blend);
                        }
                    }
                    break;
                }
            }
        }

        return TerrainHeightmap.FromRawHeights(resolution, heights);
    }

    private static float BlendValue(float current, float incoming, float opacity, ShaperBlendMode mode)
    {
        float weight = TerrainMath.Clamp01(opacity);
        float target = mode switch
        {
            ShaperBlendMode.Add => current + incoming,
            ShaperBlendMode.Min => MathF.Min(current, incoming),
            ShaperBlendMode.Max => MathF.Max(current, incoming),
            _ => incoming,
        };
        return TerrainMath.Clamp01(current + ((target - current) * weight));
    }

    private static float Smoothstep(float edge0, float edge1, float x)
    {
        float t = TerrainMath.Clamp01((x - edge0) / MathF.Max(edge1 - edge0, 1e-6f));
        return t * t * (3f - (2f * t));
    }
}
