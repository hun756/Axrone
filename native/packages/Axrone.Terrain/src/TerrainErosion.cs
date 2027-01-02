using Axrone.Random;

namespace Axrone.Terrain;

/// <summary>Options for deterministic droplet-based hydraulic erosion.</summary>
public readonly record struct HydraulicErosionOptions
{
    /// <summary>Initializes defaults matching the web engine.</summary>
    public HydraulicErosionOptions()
    {
    }

    /// <summary>Gets the PRNG seed.</summary>
    public ulong Seed { get; init; } = 1337;

    /// <summary>Gets the number of simulated droplets.</summary>
    public int Droplets { get; init; } = 12_000;

    /// <summary>Gets the maximum steps per droplet.</summary>
    public int MaxLifetime { get; init; } = 32;

    /// <summary>Gets the droplet directional inertia in <c>[0, 0.95]</c>.</summary>
    public float Inertia { get; init; } = 0.08f;

    /// <summary>Gets the sediment capacity multiplier.</summary>
    public float SedimentCapacityFactor { get; init; } = 4f;

    /// <summary>Gets the minimum sediment capacity.</summary>
    public float MinSedimentCapacity { get; init; } = 0.008f;

    /// <summary>Gets the erosion rate in <c>(0, 1]</c>.</summary>
    public float ErodeSpeed { get; init; } = 0.28f;

    /// <summary>Gets the deposition rate in <c>(0, 1]</c>.</summary>
    public float DepositSpeed { get; init; } = 0.28f;

    /// <summary>Gets the per-step water evaporation rate.</summary>
    public float EvaporateSpeed { get; init; } = 0.02f;

    /// <summary>Gets the gravitational acceleration factor.</summary>
    public float Gravity { get; init; } = 4f;
}

/// <summary>Options for talus-angle thermal erosion.</summary>
public readonly record struct ThermalErosionOptions
{
    /// <summary>Initializes defaults matching the web engine.</summary>
    public ThermalErosionOptions()
    {
    }

    /// <summary>Gets the number of relaxation iterations.</summary>
    public int Iterations { get; init; } = 24;

    /// <summary>Gets the stable talus angle in degrees.</summary>
    public float TalusAngleDeg { get; init; } = 38f;

    /// <summary>Gets the transfer fraction per iteration in <c>(0, 0.5]</c>.</summary>
    public float Strength { get; init; } = 0.35f;
}

/// <summary>
/// NativeAOT-safe deterministic Hydraulic and Thermal erosion matching
/// <c>@axrone/terrain</c>.
/// </summary>
public static class TerrainErosion
{
    /// <summary>Applies droplet-based hydraulic erosion in place.</summary>
    public static void ApplyHydraulic(
        Span<float> heights,
        TerrainDescriptor descriptor,
        HydraulicErosionOptions options = default)
    {
        descriptor.Validate();
        int res = descriptor.Resolution;
        if (heights.Length != res * res)
        {
            throw new TerrainException(
                FormattableString.Invariant($"Height buffer length {heights.Length} does not match resolution {res}."),
                TerrainErrorCode.HeightmapSizeMismatch);
        }

        int droplets = Math.Max(1, options.Droplets);
        int maxLifetime = Math.Max(4, options.MaxLifetime);
        float inertia = Math.Clamp(options.Inertia, 0f, 0.95f);
        float capacityFactor = MathF.Max(0.5f, options.SedimentCapacityFactor);
        float minCapacity = MathF.Max(1e-5f, options.MinSedimentCapacity);
        float erodeSpeed = Math.Clamp(options.ErodeSpeed, 0.01f, 1f);
        float depositSpeed = Math.Clamp(options.DepositSpeed, 0.01f, 1f);
        float evaporateSpeed = Math.Clamp(options.EvaporateSpeed, 0.005f, 0.5f);
        float gravity = MathF.Max(0.5f, options.Gravity);

        var random = new RandomEngine<Xoroshiro128PlusPlus>(options.Seed);
        float maxCoord = res - 2;

        for (var d = 0; d < droplets; d++)
        {
            float posX = random.NextSingle() * maxCoord;
            float posZ = random.NextSingle() * maxCoord;
            float dirX = 0f;
            float dirZ = 0f;
            float speed = 1f;
            float water = 1f;
            float sediment = 0f;

            for (var step = 0; step < maxLifetime; step++)
            {
                int cellX = (int)MathF.Floor(posX);
                int cellZ = (int)MathF.Floor(posZ);
                if (cellX < 0 || cellZ < 0 || cellX >= res - 1 || cellZ >= res - 1)
                {
                    break;
                }

                float offsetX = posX - cellX;
                float offsetZ = posZ - cellZ;
                int idx = (cellZ * res) + cellX;

                float hNW = heights[idx];
                float hNE = heights[idx + 1];
                float hSW = heights[idx + res];
                float hSE = heights[idx + res + 1];

                float gradX = ((hNE - hNW) * (1f - offsetZ)) + ((hSE - hSW) * offsetZ);
                float gradZ = ((hSW - hNW) * (1f - offsetX)) + ((hSE - hNE) * offsetX);
                float height =
                    (hNW * (1f - offsetX) * (1f - offsetZ)) +
                    (hNE * offsetX * (1f - offsetZ)) +
                    (hSW * (1f - offsetX) * offsetZ) +
                    (hSE * offsetX * offsetZ);

                dirX = (dirX * inertia) - (gradX * (1f - inertia));
                dirZ = (dirZ * inertia) - (gradZ * (1f - inertia));
                float len = MathF.Sqrt((dirX * dirX) + (dirZ * dirZ));
                if (len > 1e-6f)
                {
                    dirX /= len;
                    dirZ /= len;
                }
                else
                {
                    float angle = random.NextSingle() * MathF.Tau;
                    dirX = MathF.Cos(angle);
                    dirZ = MathF.Sin(angle);
                }

                float newPosX = posX + dirX;
                float newPosZ = posZ + dirZ;
                int newCellX = (int)MathF.Floor(newPosX);
                int newCellZ = (int)MathF.Floor(newPosZ);
                if (newCellX < 0 || newCellZ < 0 || newCellX >= res - 1 || newCellZ >= res - 1)
                {
                    break;
                }

                float nOffX = newPosX - newCellX;
                float nOffZ = newPosZ - newCellZ;
                int nIdx = (newCellZ * res) + newCellX;
                float newHeight =
                    (heights[nIdx] * (1f - nOffX) * (1f - nOffZ)) +
                    (heights[nIdx + 1] * nOffX * (1f - nOffZ)) +
                    (heights[nIdx + res] * (1f - nOffX) * nOffZ) +
                    (heights[nIdx + res + 1] * nOffX * nOffZ);

                float deltaHeight = newHeight - height;
                float capacity = MathF.Max(-deltaHeight * speed * water * capacityFactor, minCapacity);

                if (sediment > capacity || deltaHeight > 0f)
                {
                    float amount = deltaHeight > 0f
                        ? MathF.Min(deltaHeight, sediment)
                        : (sediment - capacity) * depositSpeed;
                    sediment -= amount;

                    heights[idx] = TerrainMath.Clamp01(heights[idx] + (amount * (1f - offsetX) * (1f - offsetZ)));
                    heights[idx + 1] = TerrainMath.Clamp01(heights[idx + 1] + (amount * offsetX * (1f - offsetZ)));
                    heights[idx + res] = TerrainMath.Clamp01(heights[idx + res] + (amount * (1f - offsetX) * offsetZ));
                    heights[idx + res + 1] = TerrainMath.Clamp01(heights[idx + res + 1] + (amount * offsetX * offsetZ));
                }
                else
                {
                    float amount = MathF.Min((capacity - sediment) * erodeSpeed, -deltaHeight);
                    sediment += amount;

                    heights[idx] = TerrainMath.Clamp01(heights[idx] - (amount * (1f - offsetX) * (1f - offsetZ)));
                    heights[idx + 1] = TerrainMath.Clamp01(heights[idx + 1] - (amount * offsetX * (1f - offsetZ)));
                    heights[idx + res] = TerrainMath.Clamp01(heights[idx + res] - (amount * (1f - offsetX) * offsetZ));
                    heights[idx + res + 1] = TerrainMath.Clamp01(heights[idx + res + 1] - (amount * offsetX * offsetZ));
                }

                speed = MathF.Sqrt(MathF.Max(0.01f, (speed * speed) + (deltaHeight * gravity)));
                water *= 1f - evaporateSpeed;
                posX = newPosX;
                posZ = newPosZ;
            }
        }
    }

    /// <summary>Applies talus-angle thermal erosion in place.</summary>
    public static void ApplyThermal(
        Span<float> heights,
        TerrainDescriptor descriptor,
        ThermalErosionOptions options = default)
    {
        descriptor.Validate();
        int res = descriptor.Resolution;
        if (heights.Length != res * res)
        {
            throw new TerrainException(
                FormattableString.Invariant($"Height buffer length {heights.Length} does not match resolution {res}."),
                TerrainErrorCode.HeightmapSizeMismatch);
        }

        int iterations = Math.Max(1, options.Iterations);
        float talusAngleDeg = Math.Clamp(options.TalusAngleDeg, 5f, 80f);
        float strength = Math.Clamp(options.Strength, 0.05f, 0.5f);

        float cellSpan = descriptor.Width / Math.Max(res - 1, 1);
        float maxHeight = MathF.Max(descriptor.MaxHeight, 1e-4f);
        float talusDelta = (MathF.Tan(talusAngleDeg * MathF.PI / 180f) * cellSpan) / maxHeight;

        var scratch = new float[heights.Length];
        ReadOnlySpan<int> offsets = [-res, res, -1, 1];

        for (var iter = 0; iter < iterations; iter++)
        {
            heights.CopyTo(scratch);
            for (var z = 1; z < res - 1; z++)
            {
                int row = z * res;
                for (var x = 1; x < res - 1; x++)
                {
                    int idx = row + x;
                    float h = scratch[idx];
                    float maxDiff = 0f;
                    float totalExcess = 0f;

                    for (var n = 0; n < 4; n++)
                    {
                        float diff = h - scratch[idx + offsets[n]];
                        if (diff > talusDelta)
                        {
                            totalExcess += diff - talusDelta;
                            if (diff > maxDiff) maxDiff = diff;
                        }
                    }

                    if (totalExcess <= 0f || maxDiff <= talusDelta)
                    {
                        continue;
                    }

                    float transfer = (maxDiff - talusDelta) * strength;
                    heights[idx] = TerrainMath.Clamp01(heights[idx] - transfer);

                    for (var n = 0; n < 4; n++)
                    {
                        int nIdx = idx + offsets[n];
                        float diff = h - scratch[nIdx];
                        if (diff > talusDelta)
                        {
                            float share = ((diff - talusDelta) / totalExcess) * transfer;
                            heights[nIdx] = TerrainMath.Clamp01(heights[nIdx] + share);
                        }
                    }
                }
            }
        }
    }
}
