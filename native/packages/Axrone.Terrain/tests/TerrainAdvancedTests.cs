namespace Axrone.Terrain.Tests;

public sealed class TerrainAdvancedTests
{
    private static readonly TerrainDescriptor s_descriptor = new(100f, 100f, 30f, 33);

    [Fact]
    public void Hydraulic_And_Thermal_Erosion_Are_Deterministic_And_Bounded()
    {
        TerrainHeightmap hmA = TerrainNoiseGenerator.Generate(s_descriptor, new TerrainNoiseOptions { Seed = 11, Octaves = 3 });
        TerrainHeightmap hmB = TerrainNoiseGenerator.Generate(s_descriptor, new TerrainNoiseOptions { Seed = 11, Octaves = 3 });
        float[] a = hmA.Heights.ToArray();
        float[] b = hmB.Heights.ToArray();

        TerrainErosion.ApplyHydraulic(a, s_descriptor, new HydraulicErosionOptions { Seed = 7, Droplets = 500 });
        TerrainErosion.ApplyHydraulic(b, s_descriptor, new HydraulicErosionOptions { Seed = 7, Droplets = 500 });
        Assert.Equal(a, b);

        TerrainErosion.ApplyThermal(a, s_descriptor, new ThermalErosionOptions { Iterations = 8, TalusAngleDeg = 30f });
        for (var i = 0; i < a.Length; i++)
        {
            Assert.InRange(a[i], 0f, 1f);
        }
    }

    [Fact]
    public void HoleMask_Cuts_Encodes_Decodes_And_Restores()
    {
        byte[] holes = TerrainHoles.CreateMask(33);
        Assert.Equal(string.Empty, TerrainHoles.Encode(holes));

        var brush = new TerrainBrushOptions { Radius = 12f, Strength = 1f };
        Assert.True(TerrainHoles.ApplyBrushStamp(holes, s_descriptor, brush, 0f, 0f, erase: false));

        string encoded = TerrainHoles.Encode(holes);
        Assert.True(TerrainHoles.IsPayload(encoded));
        Assert.Equal(holes, TerrainHoles.Decode(encoded, 33));

        Assert.True(TerrainHoles.ApplyBrushStamp(holes, s_descriptor, brush, 0f, 0f, erase: true));
        Assert.Equal(string.Empty, TerrainHoles.Encode(holes));
    }

    [Fact]
    public void ShaperCorridor_Carves_River_And_Paints_Splat_Layer()
    {
        var heights = new float[33 * 33];
        Array.Fill(heights, 0.5f);

        var splat = new byte[64 * 64 * 4];
        for (var i = 0; i < splat.Length; i += 4)
        {
            splat[i] = 255;
        }

        int modified = ShaperCorridor.ApplyCarve(
            heights,
            s_descriptor,
            new CorridorCarveOptions
            {
                Points = [new CorridorControlPoint(0.15f, 0.5f), new CorridorControlPoint(0.85f, 0.5f)],
                HalfWidth = 5f,
                Feather = 6f,
                DepthOffset = -0.15f,
                PaintLayerIndex = 1,
                Splat = splat,
                SplatResolution = 64,
            });

        Assert.True(modified > 0);
        // Center vertex (16, 16) sits directly on v = 0.5 centerline and should be carved down to ~0.35
        Assert.InRange(heights[(16 * 33) + 16], 0.34f, 0.36f);
        // Center splat texel should be painted to channel 1
        int centerSplatOff = ((32 * 64) + 32) * 4;
        Assert.True(splat[centerSplatOff + 1] > 200);
        Assert.Equal(255, splat[centerSplatOff] + splat[centerSplatOff + 1] + splat[centerSplatOff + 2] + splat[centerSplatOff + 3]);
    }

    [Fact]
    public void Heightfield_Respects_Holes_And_Updates_Regions_In_Place()
    {
        TerrainHeightmap hm = TerrainHeightmap.CreateFlat(33, 0.5f);
        byte[] holes = TerrainHoles.CreateMask(33);
        TerrainHoles.ApplyBrushStamp(holes, s_descriptor, new TerrainBrushOptions { Radius = 10f, Strength = 1f }, 0f, 0f, erase: false);

        var source = new TerrainHeightfieldSource(
            hm.Heights.ToArray(),
            33,
            33,
            s_descriptor.Width / 32f,
            s_descriptor.MaxHeight,
            s_descriptor.Length / 32f,
            holes);

        Assert.False(source.IsCellSolid(16, 16));
        Assert.True(source.IsCellSolid(0, 0));
        Assert.Null(source.SampleCollisionHeight(0f, 0f));
        Assert.InRange(source.SampleCollisionHeight(-45f, -45f)!.Value, 14.9f, 15.1f);

        float[] edited = hm.Heights.ToArray();
        edited[0] = 0.8f;
        int updated = source.UpdateRegion(edited, -50f, -50f, 4f);
        Assert.True(updated > 0);
        Assert.Equal(0.8f, source.Heights[0], precision: 4);
    }
}
