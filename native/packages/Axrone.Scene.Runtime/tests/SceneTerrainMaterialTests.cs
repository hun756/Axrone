namespace Axrone.Scene.Runtime.Tests;

using Axrone.Numeric;
using Axrone.Scene.Assets;
using Axrone.Scene.Runtime;
using Axrone.Terrain;
using FluentAssertions;
using Xunit;

public sealed class SceneTerrainMaterialTests
{
    private static TerrainLayer[] CreateLayers() =>
    [
        new TerrainLayer
        {
            Id = "grass",
            Name = "Grass",
            TextureAsset = "Assets/Textures/grass.png",
            Tiling = 10f,
            Roughness = 0.6f,
            BlendContrast = 0.3f,
        },
        new TerrainLayer
        {
            Id = "rock",
            Name = "Rock",
            TextureAsset = string.Empty,
            Tiling = 7f,
            TintHex = "#ff8000",
            Roughness = 0.9f,
            BlendContrast = 0.4f,
        },
    ];

    [Fact]
    public void SplatFactoryRegistersShaderTexturesAndUniforms()
    {
        var assets = new SceneAssetRegistry();
        var splat = new byte[64 * 64 * 4];
        splat[0] = 255;

        SceneAssetId<MaterialAssetTag> materialId = SceneTerrainSplatMaterialFactory.Ensure(
            assets,
            CreateLayers(),
            splat,
            64);

        SceneAssetId<ShaderAssetTag> shaderId = assets.CreateId<ShaderAssetTag>(
            SceneTerrainSplatMaterialFactory.ShaderName);
        assets.Shaders.TryGet(shaderId, out SceneShaderDefinition? shader).Should().BeTrue();
        shader!.FragmentSource.Should().Contain("u_SplatMap");
        shader.FragmentSource.Should().Contain("u_LayerMap0");
        shader.FragmentSource.Should().Contain("u_LayerMap3");
        shader.FragmentSource.Should().Contain("u_NormalMap0");
        shader.FragmentSource.Should().Contain("u_OrmMap0");
        shader.Uniforms.Should().Contain("u_LayerTiling");
        shader.Uniforms.Should().Contain("u_LayerRoughness");
        shader.Uniforms.Should().Contain("u_LayerNormalStrength");
        shader.Uniforms.Should().Contain("u_MixContrast");
        shader.Uniforms.Should().Contain("u_LayerCount");

        assets.Materials.TryGet(materialId, out SceneMaterialDefinition? material).Should().BeTrue();
        material!.ShaderId.Should().Be(shaderId);
        material.TextureUniforms.Keys.Should().Contain(
            [
                "u_SplatMap",
                "u_LayerMap0",
                "u_LayerMap1",
                "u_LayerMap2",
                "u_LayerMap3",
                "u_NormalMap0",
                "u_NormalMap1",
                "u_NormalMap2",
                "u_NormalMap3",
                "u_OrmMap0",
                "u_OrmMap1",
                "u_OrmMap2",
                "u_OrmMap3",
            ]);
        material.Uniforms.Keys.Should().Contain(
            ["u_LayerTiling", "u_LayerRoughness", "u_LayerNormalStrength", "u_MixContrast", "u_LayerCount"]);

        SceneAssetId<TextureAssetTag> splatId = assets.CreateId<TextureAssetTag>(
            SceneTerrainSplatMaterialFactory.SplatTextureName);
        assets.Textures.TryGet(splatId, out SceneTextureDefinition? splatTexture).Should().BeTrue();
        splatTexture!.Width.Should().Be(64);
        splatTexture.Height.Should().Be(64);
        splatTexture.Format.Should().Be(SceneTextureFormat.Rgba8);
        splatTexture.GenerateMipmaps.Should().BeFalse();

        SceneAssetId<TextureAssetTag> grassId = assets.CreateId<TextureAssetTag>(
            SceneTerrainSplatMaterialFactory.LayerTexturePrefix + "0");
        assets.Textures.TryGet(grassId, out SceneTextureDefinition? grassTexture).Should().BeTrue();
        grassTexture!.Source.Should().BeOfType<SceneTextureUrl>();

        SceneAssetId<TextureAssetTag> rockId = assets.CreateId<TextureAssetTag>(
            SceneTerrainSplatMaterialFactory.LayerTexturePrefix + "1");
        assets.Textures.TryGet(rockId, out SceneTextureDefinition? rockTexture).Should().BeTrue();
        rockTexture!.Source.Should().BeOfType<SceneTextureData>();
        rockTexture.Width.Should().Be(1);
        ((SceneTextureData)rockTexture.Source).Data.Span.ToArray().Should().Equal(255, 128, 0, 255);

        SceneAssetId<TextureAssetTag> normal0 = assets.CreateId<TextureAssetTag>(
            SceneTerrainSplatMaterialFactory.NormalTexturePrefix + "0");
        assets.Textures.TryGet(normal0, out SceneTextureDefinition? normalTexture).Should().BeTrue();
        normalTexture!.Source.Should().BeOfType<SceneTextureData>();
        ((SceneTextureData)normalTexture.Source).Data.Span.ToArray().Should().Equal(128, 128, 255, 255);

        SceneAssetId<TextureAssetTag> orm0 = assets.CreateId<TextureAssetTag>(
            SceneTerrainSplatMaterialFactory.OrmTexturePrefix + "0");
        assets.Textures.TryGet(orm0, out SceneTextureDefinition? ormTexture).Should().BeTrue();
        ormTexture!.Source.Should().BeOfType<SceneTextureData>();
        ((SceneTextureData)ormTexture.Source).Data.Span.ToArray().Should().Equal(255, 255, 0, 255);
    }

    [Fact]
    public void SplatFactoryBindsLayerNormalAndOrmAssetsWhenProvided()
    {
        var assets = new SceneAssetRegistry();
        var splat = new byte[64 * 64 * 4];
        TerrainLayer[] layers =
        [
            new TerrainLayer
            {
                Id = "grass",
                Name = "Grass",
                TextureAsset = "Assets/Textures/grass_albedo.png",
                Tiling = 10f,
                NormalTextureAsset = "Assets/Textures/grass_normal.png",
                OrmTextureAsset = "Assets/Textures/grass_orm.png",
                NormalStrength = 1.4f,
            },
        ];

        SceneAssetId<MaterialAssetTag> materialId = SceneTerrainSplatMaterialFactory.Ensure(
            assets,
            layers,
            splat,
            64);

        assets.Textures.TryGet(
            assets.CreateId<TextureAssetTag>(SceneTerrainSplatMaterialFactory.NormalTexturePrefix + "0"),
            out SceneTextureDefinition? normalTexture).Should().BeTrue();
        normalTexture!.Source.Should().BeOfType<SceneTextureUrl>();
        assets.Textures.TryGet(
            assets.CreateId<TextureAssetTag>(SceneTerrainSplatMaterialFactory.OrmTexturePrefix + "0"),
            out SceneTextureDefinition? ormTexture).Should().BeTrue();
        ormTexture!.Source.Should().BeOfType<SceneTextureUrl>();
        assets.Materials.TryGet(materialId, out SceneMaterialDefinition? material).Should().BeTrue();
        material!.Uniforms["u_LayerNormalStrength"].X.Should().BeApproximately(1.4f, 1e-5f);
    }

    [Fact]
    public void SplatFactoryRejectsInvalidBuffersAndLayerCounts()
    {
        var assets = new SceneAssetRegistry();
        var splat = new byte[64 * 64 * 4];

        new Action(() => SceneTerrainSplatMaterialFactory.Ensure(assets, CreateLayers(), splat.AsSpan(0, 10), 64))
            .Should().Throw<TerrainException>()
            .Which.Code.Should().Be(TerrainErrorCode.SplatSizeMismatch);
        new Action(() => SceneTerrainSplatMaterialFactory.Ensure(assets, CreateLayers(), splat, 32))
            .Should().Throw<TerrainException>()
            .Which.Code.Should().Be(TerrainErrorCode.InvalidResolution);

        TerrainLayer[] tooMany =
        [
            new TerrainLayer { Id = "a" },
            new TerrainLayer { Id = "b" },
            new TerrainLayer { Id = "c" },
            new TerrainLayer { Id = "d" },
            new TerrainLayer { Id = "e" },
        ];
        new Action(() => SceneTerrainSplatMaterialFactory.Ensure(assets, tooMany, splat, 64))
            .Should().Throw<TerrainException>()
            .Which.Code.Should().Be(TerrainErrorCode.ValidationFailed);
    }

    [Fact]
    public void FoliageFactoryRegistersWindShaderAndLayerMaterial()
    {
        var assets = new SceneAssetRegistry();
        var layer = new TerrainFoliageLayer
        {
            Id = "fern",
            Name = "Fern",
            Density = 0.75f,
            MinScale = 0.7f,
            MaxScale = 1.3f,
            AlignToNormal = true,
            MaxSlopeDeg = 42f,
            TintHex = "#6fa84b",
        };

        SceneAssetId<MaterialAssetTag> materialId = SceneTerrainFoliageMaterialFactory.Ensure(
            assets,
            layer,
            layerIndex: 2,
            windStrength: 0.26f);

        SceneAssetId<ShaderAssetTag> shaderId = assets.CreateId<ShaderAssetTag>(
            SceneTerrainFoliageMaterialFactory.ShaderName);
        assets.Shaders.TryGet(shaderId, out SceneShaderDefinition? shader).Should().BeTrue();
        shader!.VertexSource.Should().Contain("u_WindStrength");
        shader.FragmentSource.Should().Contain("u_LayerTint");
        assets.Materials.TryGet(materialId, out SceneMaterialDefinition? material).Should().BeTrue();
        material!.ShaderId.Should().Be(shaderId);
        material.TextureUniforms.Keys.Should().Contain("u_CardMap");
        material.Uniforms.Keys.Should().Contain(["u_WindStrength", "u_LayerTint"]);
        material.Surface.AlphaMode.Should().Be(SceneMaterialAlphaMode.Mask);
        assets.ResolveName(materialId).Should().Be("terrain/foliage/material/2");
        assets.Textures.Contains(assets.CreateId<TextureAssetTag>(SceneTerrainFoliageMaterialFactory.CardTextureName))
            .Should().BeTrue();
    }

    [Fact]
    public void FoliageFactoryRejectsInvalidLayerIndexAndWind()
    {
        var assets = new SceneAssetRegistry();
        var layer = new TerrainFoliageLayer { Id = "fern", Name = "Fern" };

        new Action(() => SceneTerrainFoliageMaterialFactory.Ensure(assets, layer, layerIndex: 4))
            .Should().Throw<TerrainException>()
            .Which.Code.Should().Be(TerrainErrorCode.ValidationFailed);
        new Action(() => SceneTerrainFoliageMaterialFactory.Ensure(assets, layer, windStrength: 1.5f))
            .Should().Throw<TerrainException>()
            .Which.Code.Should().Be(TerrainErrorCode.ValidationFailed);
    }

    [Fact]
    public void FoliageMeshAdapterPacksBatchIntoSceneVertexLayout()
    {
        TerrainMeshData source = TerrainFoliageMesh.BuildBatch(
        [
            new TerrainFoliageInstance(0f, 0f, 0f, 0f, 1f),
            new TerrainFoliageInstance(2f, 0f, 0f, 0f, 1f),
        ]);
        var assets = new SceneAssetRegistry();
        SceneAssetId<MeshAssetTag> id = assets.CreateId<MeshAssetTag>("terrain/foliage/test");

        SceneMeshDefinition definition = TerrainFoliageMeshAdapter.Create(id, source);

        definition.VertexStride.Should().Be(TerrainFoliageMeshAdapter.VertexStride);
        definition.VertexCount.Should().Be(source.VertexCount);
        definition.IndexCount.Should().Be(source.Indices.Length);
        definition.IndexFormat.Should().Be(SceneIndexFormat.UInt32);
        definition.Bounds.Should().NotBeNull();

        Vec3 first = TerrainChunkMeshAdapter.ReadPosition(definition.Vertices.Span, 0);
        first.X.Should().BeApproximately(source.Positions[0], 1e-5f);
        first.Y.Should().BeApproximately(source.Positions[1], 1e-5f);
        first.Z.Should().BeApproximately(source.Positions[2], 1e-5f);
    }

    [Fact]
    public void FoliageMeshAdapterRejectsEmptyBatch()
    {
        var assets = new SceneAssetRegistry();
        SceneAssetId<MeshAssetTag> id = assets.CreateId<MeshAssetTag>("terrain/foliage/empty");
        TerrainMeshData empty = TerrainFoliageMesh.BuildBatch([]);

        new Action(() => TerrainFoliageMeshAdapter.Create(id, empty))
            .Should().Throw<TerrainException>()
            .Which.Code.Should().Be(TerrainErrorCode.ValidationFailed);
    }

    [Fact]
    public void SplatFactoryIsIdempotent()
    {
        var assets = new SceneAssetRegistry();
        var splat = new byte[64 * 64 * 4];
        splat[0] = 255;

        SceneAssetId<MaterialAssetTag> first = SceneTerrainSplatMaterialFactory.Ensure(
            assets,
            CreateLayers(),
            splat,
            64);
        SceneAssetId<MaterialAssetTag> second = SceneTerrainSplatMaterialFactory.Ensure(
            assets,
            CreateLayers(),
            splat,
            64);

        second.Should().Be(first);
        assets.Materials.Count.Should().Be(1);
        assets.Shaders.Count.Should().Be(1);
        assets.Textures.Count.Should().Be(13);
    }
}
