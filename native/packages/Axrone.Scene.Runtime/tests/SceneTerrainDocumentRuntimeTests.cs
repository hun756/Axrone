namespace Axrone.Scene.Runtime.Tests;

using Axrone.Scene.Assets;
using Axrone.Scene.Runtime;
using Axrone.Terrain;
using FluentAssertions;
using Xunit;

public sealed class SceneTerrainDocumentRuntimeTests
{
    private static TerrainDataDocument CreateDocument(bool withSplat)
    {
        byte[]? splatBytes = null;
        string splatPayload = string.Empty;
        if (withSplat)
        {
            const int splatResolution = 64;
            splatBytes = new byte[splatResolution * splatResolution * 4];
            for (var offset = 0; offset < splatBytes.Length; offset += 4)
            {
                splatBytes[offset] = TerrainSplatMath.WeightTotal;
            }

            splatPayload = TerrainSplatCodec.Encode(splatBytes);
        }

        return new TerrainDataDocument
        {
            Source = TerrainSourceKind.Noise,
            Descriptor = new TerrainDescriptor(128f, 128f, 24f, 65),
            Noise = new TerrainNoiseOptions { Seed = 77, Frequency = 0.03f, Octaves = 3 },
            Layers =
            [
                new TerrainLayer
                {
                    Id = "grass",
                    Name = "Grass",
                    TextureAsset = "Assets/Textures/grass.png",
                    Tiling = 10f,
                    Roughness = 0.6f,
                },
                new TerrainLayer
                {
                    Id = "rock",
                    Name = "Rock",
                    Tiling = 7f,
                    TintHex = "#a0a0a0",
                    Roughness = 0.9f,
                },
            ],
            SplatResolution = 64,
            SplatData = splatPayload,
        };
    }

    [Fact]
    public void DocumentRuntimeBuildsSplatMaterialAndCommitsChunks()
    {
        using SceneWorld world = SceneRuntimeProfiles.ThreeD.Profile.CreateWorld();
        var assets = new SceneAssetRegistry();
        TerrainDataDocument document = CreateDocument(withSplat: true);

        using var runtime = new SceneTerrainDocumentRuntime(
            world,
            assets,
            document,
            new SceneTerrainRuntimeOptions { TerrainId = 42, AttachPhysics = false },
            poolCapacity: 4);

        SceneAssetId<MaterialAssetTag> splatMaterialId = assets.CreateId<MaterialAssetTag>(
            SceneTerrainSplatMaterialFactory.MaterialName);
        assets.Materials.Contains(splatMaterialId).Should().BeTrue();
        runtime.MaterialId.Should().Be(splatMaterialId);
        assets.Shaders.Contains(assets.CreateId<ShaderAssetTag>(SceneTerrainSplatMaterialFactory.ShaderName))
            .Should().BeTrue();
        assets.Textures.Count.Should().Be(5);

        var coord = new TerrainChunkCoord(0, 0);
        runtime.CommitChunk(coord).Should().BeTrue();
        runtime.ChunkCount.Should().Be(1);
        runtime.TryGetChunk(coord, out SceneTerrainChunkHandle handle).Should().BeTrue();
        handle.LodLevel.Should().Be(0);
        assets.Meshes.Count.Should().Be(1);

        runtime.RebuildChunk(coord, 1).Should().BeTrue();
        runtime.TryGetChunk(coord, out SceneTerrainChunkHandle rebuilt).Should().BeTrue();
        rebuilt.LodLevel.Should().Be(1);

        runtime.DecommitChunk(coord).Should().BeTrue();
        runtime.ChunkCount.Should().Be(0);
        assets.Meshes.Count.Should().Be(0);
    }

    [Fact]
    public void DocumentRuntimeDefaultsToFirstSplatLayerWithoutSplatPayload()
    {
        using SceneWorld world = SceneRuntimeProfiles.ThreeD.Profile.CreateWorld();
        var assets = new SceneAssetRegistry();
        TerrainDataDocument document = CreateDocument(withSplat: false);

        using var runtime = new SceneTerrainDocumentRuntime(
            world,
            assets,
            document,
            new SceneTerrainRuntimeOptions { TerrainId = 7, AttachPhysics = false },
            poolCapacity: 4);

        SceneAssetId<TextureAssetTag> splatTextureId = assets.CreateId<TextureAssetTag>(
            SceneTerrainSplatMaterialFactory.SplatTextureName);
        assets.Textures.TryGet(splatTextureId, out SceneTextureDefinition? splatTexture).Should().BeTrue();
        var source = splatTexture!.Source.Should().BeOfType<SceneTextureData>().Subject;
        source.Data.Span[0].Should().Be(TerrainSplatMath.WeightTotal);
        source.Data.Span[1].Should().Be(0);
        source.Data.Length.Should().Be(64 * 64 * 4);

        runtime.CommitChunk(new TerrainChunkCoord(0, 0)).Should().BeTrue();
        runtime.ChunkCount.Should().Be(1);
    }

    [Fact]
    public void DocumentRuntimeRejectsInvalidDocument()
    {
        using SceneWorld world = SceneRuntimeProfiles.ThreeD.Profile.CreateWorld();
        var assets = new SceneAssetRegistry();
        var invalid = new TerrainDataDocument { Format = "other" };

        new Action(() =>
            {
                using var runtime = new SceneTerrainDocumentRuntime(world, assets, invalid);
            })
            .Should().Throw<TerrainException>()
            .Which.Code.Should().Be(TerrainErrorCode.ValidationFailed);
        assets.Count.Should().Be(0);
    }
}
