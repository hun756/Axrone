namespace Axrone.Terrain.Tests;

public sealed class TerrainDataTests
{
    [Fact]
    public void Defaults_Validate_And_Support_Resolution513()
    {
        var doc = new TerrainDataDocument
        {
            Descriptor = new TerrainDescriptor(512f, 512f, 64f, 513),
        };

        doc.Validate();
        Assert.True(TerrainLimits.IsResolution(513));
        Assert.Equal(TerrainDataDocument.FormatId, doc.Format);
        Assert.Equal(TerrainDataDocument.CurrentVersion, doc.Version);
    }

    [Fact]
    public void RoundTrips_All_Payloads_Through_Json()
    {
        const int resolution = 33;
        const int splatResolution = 64;
        var heights = new float[resolution * resolution];
        Array.Fill(heights, 0.37f);
        var splat = new byte[splatResolution * splatResolution * 4];
        splat[0] = 255;
        var density = new byte[splatResolution * splatResolution];
        density[0] = 180;

        var original = new TerrainDataDocument
        {
            Source = TerrainSourceKind.Sculpted,
            HeightData = TerrainHeightCodec.Encode(heights),
            Descriptor = new TerrainDescriptor(200f, 160f, 40f, resolution),
            Noise = new TerrainNoiseOptions { Seed = 999, Frequency = 0.03f, Octaves = 5 },
            Layers =
            [
                new TerrainLayer
                {
                    Id = "grass",
                    Name = "Grass",
                    TextureAsset = "Textures/grass.png",
                    Tiling = 10f,
                },
            ],
            SplatResolution = splatResolution,
            SplatData = TerrainSplatCodec.Encode(splat),
            FoliageLayers =
            [
                new TerrainFoliageLayer
                {
                    Id = "fern",
                    Name = "Fern",
                    Density = 0.75f,
                    MinScale = 0.7f,
                    MaxScale = 1.3f,
                    AlignToNormal = true,
                    MaxSlopeDeg = 42f,
                },
            ],
            FoliageData = [TerrainFoliageDensityCodec.Encode(density)],
            FoliageSeed = 1234,
        };

        string json = original.Serialize();
        TerrainDataDocument parsed = TerrainDataDocument.Parse(json);

        Assert.Equal(original.Format, parsed.Format);
        Assert.Equal(original.Version, parsed.Version);
        Assert.Equal(original.Source, parsed.Source);
        Assert.Equal(original.HeightData, parsed.HeightData);
        Assert.Equal(original.Descriptor, parsed.Descriptor);
        Assert.Equal(original.Noise, parsed.Noise);
        Assert.Equal(original.SplatResolution, parsed.SplatResolution);
        Assert.Equal(original.SplatData, parsed.SplatData);
        Assert.Equal(original.FoliageSeed, parsed.FoliageSeed);
        Assert.Single(parsed.Layers);
        Assert.Equal("grass", parsed.Layers[0].Id);
        Assert.Single(parsed.FoliageLayers);
        Assert.Equal("fern", parsed.FoliageLayers[0].Id);
        Assert.Single(parsed.FoliageData);

        TerrainHeightmap resolved = parsed.ResolveHeightmap();
        Assert.Equal(resolution, resolved.Resolution);
        Assert.InRange(resolved.Heights[0], 0.369f, 0.371f);
    }

    [Fact]
    public void Rejects_Invalid_Format_Version_And_Corrupted_Payload()
    {
        Assert.False(TerrainDataDocument.TryParse("not-json", out _));
        Assert.False(TerrainDataDocument.TryParse("{\"format\":\"other\",\"version\":1,\"source\":\"flat\"}", out _));
        Assert.False(TerrainDataDocument.TryParse("{\"format\":\"axrone.terrain/data\",\"version\":99,\"source\":\"flat\"}", out _));

        var badPayload = new TerrainDataDocument { HeightData = "bad:123" };
        TerrainException error = Assert.Throws<TerrainException>(badPayload.Validate);
        Assert.Equal(TerrainErrorCode.SourceDecodeFailed, error.Code);
    }

    [Theory]
    [InlineData(-0.01f)]
    [InlineData(1.01f)]
    [InlineData(float.NaN)]
    public void Rejects_InvalidFoliageWindStrength(float windStrength)
    {
        var document = new TerrainDataDocument { FoliageWindStrength = windStrength };

        TerrainException error = Assert.Throws<TerrainException>(document.Validate);
        Assert.Equal(TerrainErrorCode.ValidationFailed, error.Code);
    }
}
