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
}
