namespace Axrone.Scene.Runtime;

using Axrone.Numeric;
using Axrone.Scene.Assets;
using Axrone.Terrain;

/// <summary>
/// Registers the four-layer splat terrain material and its shader. Layers are
/// blended by an RGBA splat map with triplanar steep-slope sampling, height-blend
/// contrast and per-layer tiling/roughness matching the web terrain shader.
/// </summary>
public static class SceneTerrainSplatMaterialFactory
{
    /// <summary>Shader asset name for the splat terrain shader.</summary>
    public const string ShaderName = "terrain/splat/shader";

    /// <summary>Material asset name for the splat terrain material.</summary>
    public const string MaterialName = "terrain/splat/material";

    /// <summary>Splat map texture asset name.</summary>
    public const string SplatTextureName = "terrain/splat/map";

    /// <summary>Texture asset name prefix for layer albedo textures.</summary>
    public const string LayerTexturePrefix = "terrain/splat/layer/";

    /// <summary>Texture asset name prefix for layer normal maps.</summary>
    public const string NormalTexturePrefix = "terrain/splat/normal/";

    /// <summary>Texture asset name prefix for layer ORM maps.</summary>
    public const string OrmTexturePrefix = "terrain/splat/orm/";

    private const string VertexSource = """
        #version 330 core

        in vec3 a_Position;
        in vec3 a_Normal;
        in vec2 a_UV0;

        uniform mat4 u_Model;
        uniform mat4 u_ViewProjection;

        out vec3 v_Normal;
        out vec3 v_WorldPos;
        out vec2 v_UV;

        void main()
        {
            vec4 world = u_Model * vec4(a_Position, 1.0);
            gl_Position = u_ViewProjection * world;
            v_Normal = mat3(u_Model) * a_Normal;
            v_WorldPos = world.xyz;
            v_UV = a_UV0;
        }
        """;

    private const string FragmentSource = """
        #version 330 core

        in vec3 v_Normal;
        in vec3 v_WorldPos;
        in vec2 v_UV;

        uniform sampler2D u_SplatMap;
        uniform sampler2D u_LayerMap0;
        uniform sampler2D u_LayerMap1;
        uniform sampler2D u_LayerMap2;
        uniform sampler2D u_LayerMap3;
        uniform sampler2D u_NormalMap0;
        uniform sampler2D u_NormalMap1;
        uniform sampler2D u_NormalMap2;
        uniform sampler2D u_NormalMap3;
        uniform sampler2D u_OrmMap0;
        uniform sampler2D u_OrmMap1;
        uniform sampler2D u_OrmMap2;
        uniform sampler2D u_OrmMap3;
        uniform vec4 u_LayerTiling;
        uniform vec4 u_LayerRoughness;
        uniform vec4 u_LayerNormalStrength;
        uniform float u_LayerCount;
        uniform float u_MixContrast;
        uniform vec4 u_Albedo;
        uniform vec3 u_LightDirection;
        uniform vec3 u_LightColor;
        uniform float u_LightIntensity;
        uniform vec3 u_AmbientLight;

        out vec4 o_FragColor;

        vec3 sampleTerrainLayer(sampler2D layerMap, float tiling, vec3 worldNormal)
        {
            if (worldNormal.y > 0.82)
            {
                return texture(layerMap, v_UV * tiling).rgb;
            }
            vec3 blend = pow(abs(worldNormal), vec3(4.0));
            blend /= max(blend.x + blend.y + blend.z, 1e-4);
            vec3 projX = texture(layerMap, v_WorldPos.zy * (tiling * 0.25)).rgb;
            vec3 projY = texture(layerMap, v_UV * tiling).rgb;
            vec3 projZ = texture(layerMap, v_WorldPos.xy * (tiling * 0.25)).rgb;
            return (projX * blend.x) + (projY * blend.y) + (projZ * blend.z);
        }

        float terrainLayerHeight(sampler2D layerMap, float tiling)
        {
            vec3 rgb = texture(layerMap, v_UV * tiling).rgb;
            return dot(rgb, vec3(0.2126, 0.7152, 0.0722));
        }

        vec3 applyTerrainNormalMap(sampler2D normalMap, float strength, vec3 worldNormal, vec2 uv)
        {
            vec3 encoded = (texture(normalMap, uv).xyz * 2.0) - 1.0;
            encoded.xy *= strength;
            vec3 up = abs(worldNormal.y) < 0.99 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
            vec3 tangent = normalize(cross(up, worldNormal));
            vec3 bitangent = cross(worldNormal, tangent);
            return normalize((tangent * encoded.x) + (bitangent * encoded.y) + (worldNormal * max(encoded.z, 0.0)));
        }

        void main()
        {
            vec3 surfaceNormal = normalize(v_Normal);
            vec4 splat = texture(u_SplatMap, v_UV);
            float layerCount = max(u_LayerCount, 1.0);

            float w0 = splat.r;
            float w1 = layerCount > 1.0 ? splat.g : 0.0;
            float w2 = layerCount > 2.0 ? splat.b : 0.0;
            float w3 = layerCount > 3.0 ? splat.a : 0.0;
            float weightSum = max(w0 + w1 + w2 + w3, 1e-4);
            w0 /= weightSum;
            w1 /= weightSum;
            w2 /= weightSum;
            w3 /= weightSum;

            float h0 = terrainLayerHeight(u_LayerMap0, u_LayerTiling.x);
            float h1 = terrainLayerHeight(u_LayerMap1, u_LayerTiling.y);
            float h2 = terrainLayerHeight(u_LayerMap2, u_LayerTiling.z);
            float h3 = terrainLayerHeight(u_LayerMap3, u_LayerTiling.w);
            float heightSum = max((h0 * w0) + (h1 * w1) + (h2 * w2) + (h3 * w3), 1e-4);

            float contrast = clamp(u_MixContrast, 0.04, 0.8);
            w0 *= mix(1.0, clamp(h0 / heightSum, 0.0, 2.0), contrast);
            w1 *= mix(1.0, clamp(h1 / heightSum, 0.0, 2.0), contrast);
            w2 *= mix(1.0, clamp(h2 / heightSum, 0.0, 2.0), contrast);
            w3 *= mix(1.0, clamp(h3 / heightSum, 0.0, 2.0), contrast);
            float finalSum = max(w0 + w1 + w2 + w3, 1e-4);

            vec3 albedo =
                (sampleTerrainLayer(u_LayerMap0, u_LayerTiling.x, surfaceNormal) * w0 +
                 sampleTerrainLayer(u_LayerMap1, u_LayerTiling.y, surfaceNormal) * w1 +
                 sampleTerrainLayer(u_LayerMap2, u_LayerTiling.z, surfaceNormal) * w2 +
                 sampleTerrainLayer(u_LayerMap3, u_LayerTiling.w, surfaceNormal) * w3) / finalSum;
            vec4 orm0 = texture(u_OrmMap0, v_UV * u_LayerTiling.x);
            vec4 orm1 = texture(u_OrmMap1, v_UV * u_LayerTiling.y);
            vec4 orm2 = texture(u_OrmMap2, v_UV * u_LayerTiling.z);
            vec4 orm3 = texture(u_OrmMap3, v_UV * u_LayerTiling.w);
            float ormOcclusion = ((orm0.r * w0) + (orm1.r * w1) + (orm2.r * w2) + (orm3.r * w3)) / finalSum;
            float ormRoughness = ((orm0.g * w0) + (orm1.g * w1) + (orm2.g * w2) + (orm3.g * w3)) / finalSum;
            albedo *= ormOcclusion;
            float roughness =
                (((u_LayerRoughness.x * w0) + (u_LayerRoughness.y * w1) +
                  (u_LayerRoughness.z * w2) + (u_LayerRoughness.w * w3)) / finalSum) * ormRoughness;
            vec3 mappedNormal = normalize(
                applyTerrainNormalMap(u_NormalMap0, u_LayerNormalStrength.x, surfaceNormal, v_UV * u_LayerTiling.x) * w0 +
                applyTerrainNormalMap(u_NormalMap1, u_LayerNormalStrength.y, surfaceNormal, v_UV * u_LayerTiling.y) * w1 +
                applyTerrainNormalMap(u_NormalMap2, u_LayerNormalStrength.z, surfaceNormal, v_UV * u_LayerTiling.z) * w2 +
                applyTerrainNormalMap(u_NormalMap3, u_LayerNormalStrength.w, surfaceNormal, v_UV * u_LayerTiling.w) * w3);

            vec3 lightDirection = length(u_LightDirection) > 1e-5
                ? normalize(u_LightDirection)
                : vec3(0.0, 1.0, 0.0);
            float diffuse = max(dot(mappedNormal, lightDirection), 0.0);
            vec3 light = u_AmbientLight + (u_LightColor * u_LightIntensity * diffuse);
            float specular = pow(1.0 - clamp(roughness, 0.04, 1.0), 2.0) * 0.05;
            o_FragColor = vec4(albedo * light * u_Albedo.rgb + (u_LightColor * specular), 1.0);
        }
        """;

    private static readonly (float R, float G, float B)[] PlaceholderColors =
    [
        (0.42f, 0.55f, 0.32f),
        (0.52f, 0.45f, 0.34f),
        (0.50f, 0.50f, 0.52f),
        (0.90f, 0.90f, 0.88f),
    ];

    /// <summary>
    /// Ensures the splat terrain shader, splat map texture, layer textures and material exist.
    /// </summary>
    /// <param name="assets">Asset catalog to populate.</param>
    /// <param name="layers">Terrain layers (up to four).</param>
    /// <param name="splatRgba">RGBA splat weights in row-major order.</param>
    /// <param name="splatResolution">Splat map resolution per side.</param>
    /// <returns>The splat terrain material id.</returns>
    public static SceneAssetId<MaterialAssetTag> Ensure(
        SceneAssetRegistry assets,
        IReadOnlyList<TerrainLayer> layers,
        ReadOnlySpan<byte> splatRgba,
        int splatResolution)
    {
        ArgumentNullException.ThrowIfNull(assets);
        ArgumentNullException.ThrowIfNull(layers);
        TerrainLimits.AssertSplatResolution(splatResolution);
        if (splatRgba.Length != splatResolution * splatResolution * 4)
        {
            throw new TerrainException(
                FormattableString.Invariant(
                    $"Splat buffer length {splatRgba.Length} does not match resolution {splatResolution}."),
                TerrainErrorCode.SplatSizeMismatch);
        }

        if (layers.Count > TerrainLimits.MaxLayers)
        {
            throw new TerrainException(
                FormattableString.Invariant(
                    $"Terrain supports at most {TerrainLimits.MaxLayers} splat layers, received {layers.Count}."),
                TerrainErrorCode.ValidationFailed);
        }

        SceneAssetId<ShaderAssetTag> shaderId = assets.CreateId<ShaderAssetTag>(ShaderName);
        if (!assets.Shaders.Contains(shaderId))
        {
            assets.Shaders.Register(CreateShader(shaderId));
        }

        SceneAssetId<TextureAssetTag> splatTextureId = EnsureSplatTexture(assets, splatRgba, splatResolution);
        SceneAssetId<TextureAssetTag>[] layerTextureIds = EnsureLayerTextures(assets, layers);
        SceneAssetId<TextureAssetTag>[] normalTextureIds = EnsureLayerChannelTextures(
            assets,
            layers,
            NormalTexturePrefix,
            layer => layer.NormalTextureAsset,
            new byte[] { 128, 128, 255, 255 });
        SceneAssetId<TextureAssetTag>[] ormTextureIds = EnsureLayerChannelTextures(
            assets,
            layers,
            OrmTexturePrefix,
            layer => layer.OrmTextureAsset,
            new byte[] { 255, 255, 0, 255 });

        SceneAssetId<MaterialAssetTag> materialId = assets.CreateId<MaterialAssetTag>(MaterialName);
        if (!assets.Materials.Contains(materialId))
        {
            assets.Materials.Register(CreateMaterial(
                materialId,
                shaderId,
                layers,
                splatTextureId,
                layerTextureIds,
                normalTextureIds,
                ormTextureIds));
        }

        return materialId;
    }

    private static SceneShaderDefinition CreateShader(SceneAssetId<ShaderAssetTag> shaderId)
    {
        var attributes = new Dictionary<SceneMeshSemantic, string>
        {
            [SceneMeshSemantic.Position] = "a_Position",
            [SceneMeshSemantic.Normal] = "a_Normal",
            [SceneMeshSemantic.Uv0] = "a_UV0",
        };

        return new SceneShaderDefinition(
            shaderId,
            VertexSource,
            FragmentSource,
            uniforms:
            [
                "u_Model",
                "u_ViewProjection",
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
                "u_LayerTiling",
                "u_LayerRoughness",
                "u_LayerNormalStrength",
                "u_LayerCount",
                "u_MixContrast",
                "u_Albedo",
                "u_LightDirection",
                "u_LightColor",
                "u_LightIntensity",
                "u_AmbientLight",
            ],
            attributes: attributes,
            cull: false);
    }

    private static SceneAssetId<TextureAssetTag> EnsureSplatTexture(
        SceneAssetRegistry assets,
        ReadOnlySpan<byte> splatRgba,
        int splatResolution)
    {
        SceneAssetId<TextureAssetTag> id = assets.CreateId<TextureAssetTag>(SplatTextureName);
        if (!assets.Textures.Contains(id))
        {
            var texture = new SceneTextureDefinition(
                id,
                new SceneTextureData(splatRgba.ToArray()),
                SceneTextureFormat.Rgba8,
                splatResolution,
                splatResolution,
                generateMipmaps: false);
            assets.Textures.Register(texture);
        }

        return id;
    }

    private static SceneAssetId<TextureAssetTag>[] EnsureLayerTextures(
        SceneAssetRegistry assets,
        IReadOnlyList<TerrainLayer> layers)
    {
        var ids = new SceneAssetId<TextureAssetTag>[TerrainLimits.MaxLayers];
        for (var index = 0; index < TerrainLimits.MaxLayers; index++)
        {
            SceneAssetId<TextureAssetTag> id = assets.CreateId<TextureAssetTag>(
                FormattableString.Invariant($"{LayerTexturePrefix}{index}"));
            ids[index] = id;
            if (assets.Textures.Contains(id))
            {
                continue;
            }

            SceneTextureDefinition texture;
            if (index < layers.Count && !string.IsNullOrWhiteSpace(layers[index].TextureAsset))
            {
                texture = new SceneTextureDefinition(
                    id,
                    new SceneTextureUrl(layers[index].TextureAsset),
                    SceneTextureFormat.Srgba8);
            }
            else
            {
                (float r, float g, float b) = ParseTint(
                    index < layers.Count ? layers[index].TintHex : string.Empty,
                    PlaceholderColors[index]);
                texture = new SceneTextureDefinition(
                    id,
                    new SceneTextureData(new byte[] { ToByte(r), ToByte(g), ToByte(b), 255 }),
                    SceneTextureFormat.Rgba8,
                    generateMipmaps: false);
            }

            assets.Textures.Register(texture);
        }

        return ids;
    }

    private static SceneAssetId<TextureAssetTag>[] EnsureLayerChannelTextures(
        SceneAssetRegistry assets,
        IReadOnlyList<TerrainLayer> layers,
        string prefix,
        Func<TerrainLayer, string> assetSelector,
        byte[] fallbackRgba)
    {
        var ids = new SceneAssetId<TextureAssetTag>[TerrainLimits.MaxLayers];
        for (var index = 0; index < TerrainLimits.MaxLayers; index++)
        {
            SceneAssetId<TextureAssetTag> id = assets.CreateId<TextureAssetTag>(
                FormattableString.Invariant($"{prefix}{index}"));
            ids[index] = id;
            if (assets.Textures.Contains(id))
            {
                continue;
            }

            string asset = index < layers.Count ? assetSelector(layers[index]) : string.Empty;
            SceneTextureDefinition texture = !string.IsNullOrWhiteSpace(asset)
                ? new SceneTextureDefinition(
                    id,
                    new SceneTextureUrl(asset),
                    SceneTextureFormat.Srgba8)
                : new SceneTextureDefinition(
                    id,
                    new SceneTextureData(fallbackRgba.ToArray()),
                    SceneTextureFormat.Rgba8,
                    generateMipmaps: false);
            assets.Textures.Register(texture);
        }

        return ids;
    }

    private static SceneMaterialDefinition CreateMaterial(
        SceneAssetId<MaterialAssetTag> materialId,
        SceneAssetId<ShaderAssetTag> shaderId,
        IReadOnlyList<TerrainLayer> layers,
        SceneAssetId<TextureAssetTag> splatTextureId,
        SceneAssetId<TextureAssetTag>[] layerTextureIds,
        SceneAssetId<TextureAssetTag>[] normalTextureIds,
        SceneAssetId<TextureAssetTag>[] ormTextureIds)
    {
        Span<float> tiling = stackalloc float[TerrainLimits.MaxLayers];
        Span<float> roughness = stackalloc float[TerrainLimits.MaxLayers];
        Span<float> normalStrength = stackalloc float[TerrainLimits.MaxLayers];
        var blendContrastSum = 0f;
        var blendContrastCount = 0;
        for (var index = 0; index < TerrainLimits.MaxLayers; index++)
        {
            TerrainLayer layer = index < layers.Count ? layers[index] : new TerrainLayer();
            tiling[index] = index < layers.Count ? layer.Tiling : 8f;
            roughness[index] = index < layers.Count ? layer.Roughness : 0.85f;
            normalStrength[index] = index < layers.Count ? layer.NormalStrength : 1f;
            if (index < layers.Count)
            {
                blendContrastSum += layer.BlendContrast;
                blendContrastCount++;
            }
        }

        float mixContrast = blendContrastCount > 0
            ? Math.Clamp(blendContrastSum / blendContrastCount, 0.04f, 0.8f)
            : 0.22f;
        var textureUniforms = new Dictionary<string, SceneMaterialTextureBinding>(StringComparer.Ordinal)
        {
            ["u_SplatMap"] = new SceneMaterialTextureBinding(splatTextureId),
        };
        for (var index = 0; index < TerrainLimits.MaxLayers; index++)
        {
            textureUniforms[FormattableString.Invariant($"u_LayerMap{index}")] =
                new SceneMaterialTextureBinding(layerTextureIds[index]);
            textureUniforms[FormattableString.Invariant($"u_NormalMap{index}")] =
                new SceneMaterialTextureBinding(normalTextureIds[index]);
            textureUniforms[FormattableString.Invariant($"u_OrmMap{index}")] =
                new SceneMaterialTextureBinding(ormTextureIds[index]);
        }

        var uniforms = new Dictionary<string, SceneUniformValue>(StringComparer.Ordinal)
        {
            ["u_LayerTiling"] = SceneUniformValue.FromVec4(new Vec4(tiling[0], tiling[1], tiling[2], tiling[3])),
            ["u_LayerRoughness"] = SceneUniformValue.FromVec4(new Vec4(roughness[0], roughness[1], roughness[2], roughness[3])),
            ["u_LayerNormalStrength"] = SceneUniformValue.FromVec4(new Vec4(normalStrength[0], normalStrength[1], normalStrength[2], normalStrength[3])),
            ["u_LayerCount"] = SceneUniformValue.FromFloat(Math.Max(layers.Count, 1)),
            ["u_MixContrast"] = SceneUniformValue.FromFloat(mixContrast),
        };

        var surface = new SceneMaterialSurface
        {
            Albedo = new Vec4(1f, 1f, 1f, 1f),
            Roughness = 1f,
            Metallic = 0f,
        };

        return new SceneMaterialDefinition(
            materialId,
            shaderId,
            surface,
            passes: [new SceneMaterialPass("main", cull: false)],
            uniforms: uniforms,
            textureUniforms: textureUniforms);
    }

    private static (float R, float G, float B) ParseTint(string? tintHex, (float R, float G, float B) fallback)
    {
        if (string.IsNullOrEmpty(tintHex) || tintHex[0] != '#' || tintHex.Length != 7)
        {
            return fallback;
        }

        if (!byte.TryParse(tintHex.AsSpan(1, 2), System.Globalization.NumberStyles.HexNumber, null, out byte r) ||
            !byte.TryParse(tintHex.AsSpan(3, 2), System.Globalization.NumberStyles.HexNumber, null, out byte g) ||
            !byte.TryParse(tintHex.AsSpan(5, 2), System.Globalization.NumberStyles.HexNumber, null, out byte b))
        {
            return fallback;
        }

        return (r / 255f, g / 255f, b / 255f);
    }

    private static byte ToByte(float value) => (byte)Math.Clamp((int)MathF.Round(value * 255f), 0, 255);
}
