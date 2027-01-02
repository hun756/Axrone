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

    [Fact]
    public void Parses_WebGoldenFixture_AndRoundTripsAllMetadata()
    {
        string fixturePath = Path.Combine(AppContext.BaseDirectory, "Fixtures", "web-terrain-v1.terrain.json");
        TerrainDataDocument document = TerrainDataDocument.Parse(File.ReadAllText(fixturePath));

        Assert.Equal(TerrainDataDocument.FormatId, document.Format);
        Assert.Equal(1, document.Version);
        Assert.Equal(TerrainSourceKind.Noise, document.Source);
        Assert.Equal("Assets/Heightmaps/terrain_demo.png", document.HeightmapAsset);
        Assert.Equal(new TerrainDescriptor(100f, 80f, 24f, 33), document.Descriptor);
        Assert.Equal(9001UL, document.Noise.Seed);
        Assert.Equal(0.035f, document.Noise.Frequency, precision: 4);
        Assert.Equal(5, document.Noise.Octaves);

        Assert.Equal(2, document.Layers.Length);
        TerrainLayer grass = document.Layers[0];
        Assert.Equal("grass", grass.Id);
        Assert.Equal("Assets/Textures/grass_albedo.png", grass.TextureAsset);
        Assert.Equal("Assets/Textures/grass_normal.png", grass.NormalTextureAsset);
        Assert.Equal("Assets/Textures/grass_orm.png", grass.OrmTextureAsset);
        Assert.Equal("Assets/Textures/grass_height.png", grass.HeightTextureAsset);
        Assert.Equal(1.25f, grass.NormalStrength, precision: 4);
        Assert.Equal("#6fa84b", grass.TintHex);
        Assert.Equal(0.62f, grass.Roughness, precision: 4);
        Assert.Equal(0.34f, grass.BlendContrast, precision: 4);
        TerrainLayer rock = document.Layers[1];
        Assert.Equal("rock", rock.Id);
        Assert.Equal(7.5f, rock.Tiling, precision: 4);
        Assert.Equal("#8a8f96", rock.TintHex);
        Assert.Equal(0.91f, rock.Roughness, precision: 4);
        Assert.Equal(0.22f, rock.BlendContrast, precision: 4);

        Assert.Single(document.FoliageLayers);
        TerrainFoliageLayer fern = document.FoliageLayers[0];
        Assert.Equal("fern", fern.Id);
        Assert.Equal("Assets/Meshes/fern.fbx", fern.MeshAsset);
        Assert.Equal(0.75f, fern.Density, precision: 4);
        Assert.True(fern.AlignToNormal);
        Assert.Equal(42f, fern.MaxSlopeDeg, precision: 4);
        Assert.Equal("#7fbf5a", fern.TintHex);
        Assert.Equal(32f, fern.Lod0Distance, precision: 4);
        Assert.Equal(84f, fern.Lod1Distance, precision: 4);
        Assert.Equal(170f, fern.CullDistance, precision: 4);
        Assert.Equal(9876, document.FoliageSeed);
        Assert.Equal(0.31f, document.FoliageWindStrength, precision: 4);

        byte[] holes = TerrainHoles.Decode(document.HoleData, 33);
        Assert.Equal(1, holes[0]);
        Assert.Equal(1, holes[561]);
        Assert.Equal(0, holes[1]);

        Assert.NotNull(document.ShaperStack);
        Assert.Equal(3, document.ShaperStack!.Ops.Count);
        Assert.IsType<ShaperNoiseOp>(document.ShaperStack.Ops[0]);
        Assert.IsType<ShaperRadialStampOp>(document.ShaperStack.Ops[1]);
        Assert.IsType<ShaperFlattenPadOp>(document.ShaperStack.Ops[2]);

        string reserialized = document.Serialize(indented: false);
        TerrainDataDocument reparsed = TerrainDataDocument.Parse(reserialized);
        Assert.Equal(grass.HeightTextureAsset, reparsed.Layers[0].HeightTextureAsset);
        Assert.Equal(grass.TintHex, reparsed.Layers[0].TintHex);
        Assert.Equal(grass.Roughness, reparsed.Layers[0].Roughness);
        Assert.Equal(grass.BlendContrast, reparsed.Layers[0].BlendContrast);
        Assert.Equal(fern.TintHex, reparsed.FoliageLayers[0].TintHex);
        Assert.Equal(fern.Lod0Distance, reparsed.FoliageLayers[0].Lod0Distance);
        Assert.Equal(fern.Lod1Distance, reparsed.FoliageLayers[0].Lod1Distance);
        Assert.Equal(fern.CullDistance, reparsed.FoliageLayers[0].CullDistance);
        Assert.Equal(document.FoliageWindStrength, reparsed.FoliageWindStrength);
        Assert.Equal(document.HoleData, reparsed.HoleData);
        Assert.Equal(document.ShaperStack!.Ops.Count, reparsed.ShaperStack!.Ops.Count);
    }
}
