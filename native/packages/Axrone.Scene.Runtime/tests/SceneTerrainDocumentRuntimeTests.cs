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
        assets.Textures.Count.Should().Be(13);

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
    public void DocumentRuntimeCreatesFoliageMaterialsForDocumentLayers()
    {
        using SceneWorld world = SceneRuntimeProfiles.ThreeD.Profile.CreateWorld();
        var assets = new SceneAssetRegistry();
        TerrainDataDocument document = CreateDocument(withSplat: false);
        var withFoliage = new TerrainDataDocument
        {
            Source = document.Source,
            Descriptor = document.Descriptor,
            Noise = document.Noise,
            Layers = document.Layers,
            SplatResolution = document.SplatResolution,
            FoliageSeed = 4321,
            FoliageWindStrength = 0.3f,
            FoliageLayers =
            [
                new TerrainFoliageLayer
                {
                    Id = "fern",
                    Name = "Fern",
                    MeshAsset = "Assets/Meshes/fern.fbx",
                    Density = 0.75f,
                    MinScale = 0.7f,
                    MaxScale = 1.3f,
                    AlignToNormal = true,
                    MaxSlopeDeg = 42f,
                    TintHex = "#6fa84b",
                },
                new TerrainFoliageLayer
                {
                    Id = "grass",
                    Name = "Grass",
                    Density = 0.5f,
                    MinScale = 0.8f,
                    MaxScale = 1.4f,
                    AlignToNormal = false,
                    MaxSlopeDeg = 60f,
                },
            ],
        };

        using var runtime = new SceneTerrainDocumentRuntime(
            world,
            assets,
            withFoliage,
            new SceneTerrainRuntimeOptions { TerrainId = 11, AttachPhysics = false },
            poolCapacity: 4);

        runtime.FoliageMaterialIds.Should().HaveCount(2);
        SceneAssetId<MaterialAssetTag> fernMaterialId = assets.CreateId<MaterialAssetTag>(
            SceneTerrainFoliageMaterialFactory.MaterialPrefix + "0");
        runtime.FoliageMaterialIds[0].Should().Be(fernMaterialId);
        assets.Materials.TryGet(fernMaterialId, out SceneMaterialDefinition? fernMaterial).Should().BeTrue();
        fernMaterial!.Uniforms["u_WindStrength"].X.Should().BeApproximately(0.3f, 1e-5f);
        assets.Materials.Count.Should().Be(3);
        assets.Textures.Contains(assets.CreateId<TextureAssetTag>(SceneTerrainFoliageMaterialFactory.CardTextureName))
            .Should().BeTrue();
    }

    [Fact]
    public void DocumentRuntimeSpawnsAndCleansUpChunkFoliageEntities()
    {
        using SceneWorld world = SceneRuntimeProfiles.ThreeD.Profile.CreateWorld();
        var assets = new SceneAssetRegistry();
        TerrainDataDocument baseDocument = CreateDocument(withSplat: false);
        var density = new byte[64 * 64];
        Array.Fill(density, (byte)255);
        var document = new TerrainDataDocument
        {
            Source = baseDocument.Source,
            Descriptor = baseDocument.Descriptor,
            Noise = baseDocument.Noise,
            Layers = baseDocument.Layers,
            SplatResolution = baseDocument.SplatResolution,
            FoliageSeed = 4321,
            FoliageWindStrength = 0.2f,
            FoliageLayers =
            [
                new TerrainFoliageLayer
                {
                    Id = "fern",
                    Name = "Fern",
                    MeshAsset = "Assets/Meshes/fern.fbx",
                    Density = 0.8f,
                    MinScale = 0.7f,
                    MaxScale = 1.3f,
                    AlignToNormal = true,
                    MaxSlopeDeg = 90f,
                    TintHex = "#6fa84b",
                },
                new TerrainFoliageLayer
                {
                    Id = "grass",
                    Name = "Grass",
                    Density = 0.5f,
                    MinScale = 0.8f,
                    MaxScale = 1.4f,
                    AlignToNormal = false,
                    MaxSlopeDeg = 60f,
                },
            ],
            FoliageData = [TerrainFoliageDensityCodec.Encode(density), string.Empty],
        };

        using var runtime = new SceneTerrainDocumentRuntime(
            world,
            assets,
            document,
            new SceneTerrainRuntimeOptions { TerrainId = 21, AttachPhysics = false },
            poolCapacity: 4);

        var coord = new TerrainChunkCoord(0, 0);
        runtime.CommitChunk(coord).Should().BeTrue();
        runtime.FoliageEntityCount.Should().Be(1);
        assets.Meshes.Count.Should().Be(2);
        world.ActiveEntityCount.Should().Be(2);

        runtime.DecommitChunk(coord).Should().BeTrue();
        runtime.FoliageEntityCount.Should().Be(0);
        assets.Meshes.Count.Should().Be(0);
        world.ActiveEntityCount.Should().Be(0);
    }

    [Fact]
    public void DocumentRuntimeDisposesSpawnedFoliageEntities()
    {
        using SceneWorld world = SceneRuntimeProfiles.ThreeD.Profile.CreateWorld();
        var assets = new SceneAssetRegistry();
        TerrainDataDocument baseDocument = CreateDocument(withSplat: false);
        var density = new byte[64 * 64];
        Array.Fill(density, (byte)255);
        var document = new TerrainDataDocument
        {
            Source = baseDocument.Source,
            Descriptor = baseDocument.Descriptor,
            Noise = baseDocument.Noise,
            Layers = baseDocument.Layers,
            SplatResolution = baseDocument.SplatResolution,
            FoliageLayers =
            [
                new TerrainFoliageLayer
                {
                    Id = "fern",
                    Name = "Fern",
                    Density = 0.8f,
                    MinScale = 0.7f,
                    MaxScale = 1.3f,
                    AlignToNormal = false,
                    MaxSlopeDeg = 90f,
                },
            ],
            FoliageData = [TerrainFoliageDensityCodec.Encode(density)],
        };

        var runtime = new SceneTerrainDocumentRuntime(
            world,
            assets,
            document,
            new SceneTerrainRuntimeOptions { TerrainId = 22, AttachPhysics = false },
            poolCapacity: 4);
        runtime.CommitChunk(new TerrainChunkCoord(0, 0)).Should().BeTrue();
        runtime.FoliageEntityCount.Should().Be(1);
        world.ActiveEntityCount.Should().Be(2);

        runtime.Dispose();

        runtime.FoliageEntityCount.Should().Be(0);
        assets.Meshes.Count.Should().Be(0);
        world.ActiveEntityCount.Should().Be(0);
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
