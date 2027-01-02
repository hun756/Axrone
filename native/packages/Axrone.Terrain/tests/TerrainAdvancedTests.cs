namespace Axrone.Terrain.Tests;

public sealed class TerrainAdvancedTests
{
    private static readonly TerrainDescriptor s_descriptor = new(100f, 100f, 30f, 33);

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
