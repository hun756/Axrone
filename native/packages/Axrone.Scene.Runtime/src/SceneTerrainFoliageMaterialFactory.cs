namespace Axrone.Scene.Runtime;

using Axrone.Numeric;
using Axrone.Scene.Assets;
using Axrone.Terrain;

/// <summary>
/// Registers the instanced wind-animated foliage material and its shader. Wind strength
/// and layer tint mirror the web foliage shader contract.
/// </summary>
public static class SceneTerrainFoliageMaterialFactory
{
    /// <summary>Shader asset name for the foliage shader.</summary>
    public const string ShaderName = "terrain/foliage/shader";

    /// <summary>Material asset name prefix for per-layer foliage materials.</summary>
    public const string MaterialPrefix = "terrain/foliage/material/";

    /// <summary>Foliage card texture asset name.</summary>
    public const string CardTextureName = "terrain/foliage/card";

    private const string VertexSource = """
        #version 330 core

        in vec3 a_Position;
        in vec3 a_Normal;
        in vec2 a_UV0;

        uniform mat4 u_Model;
        uniform mat4 u_ViewProjection;
        uniform float u_Time;
        uniform float u_WindStrength;

        out vec3 v_Normal;
        out vec2 v_UV;

        void main()
        {
            vec4 world = u_Model * vec4(a_Position, 1.0);
            float heightFactor = clamp(a_Position.y, 0.0, 1.0);
            float phase = (world.x * 0.35) + (world.z * 0.27);
            float sway = sin((u_Time * 2.1) + phase) * u_WindStrength * 0.45 * heightFactor;
            world.x += sway;
            world.z += sway * 0.6;
            gl_Position = u_ViewProjection * world;
            v_Normal = mat3(u_Model) * a_Normal;
            v_UV = a_UV0;
        }
        """;

    private const string FragmentSource = """
        #version 330 core

        in vec3 v_Normal;
        in vec2 v_UV;

        uniform sampler2D u_CardMap;
        uniform vec3 u_LayerTint;
        uniform vec3 u_LightDirection;
        uniform vec3 u_LightColor;
        uniform float u_LightIntensity;
        uniform vec3 u_AmbientLight;

        out vec4 o_FragColor;

        void main()
        {
            vec3 normal = normalize(v_Normal);
            vec3 lightDirection = length(u_LightDirection) > 1e-5
                ? normalize(u_LightDirection)
                : vec3(0.0, 1.0, 0.0);
            float diffuse = max(dot(normal, lightDirection), 0.0);
            vec3 light = u_AmbientLight + (u_LightColor * u_LightIntensity * diffuse);
            vec4 card = texture(u_CardMap, v_UV);
            float alpha = card.a;
            if (alpha <= 0.01)
            {
                discard;
            }
            o_FragColor = vec4(card.rgb * u_LayerTint * light, alpha);
        }
        """;

    /// <summary>
    /// Ensures the foliage shader, card texture and per-layer material exist.
    /// </summary>
    /// <param name="assets">Asset catalog to populate.</param>
    /// <param name="layer">Foliage layer definition.</param>
    /// <param name="layerIndex">Layer slot used for the material asset name and placeholder tint.</param>
    /// <param name="windStrength">Global foliage wind strength in <c>[0, 1]</c>.</param>
    /// <returns>The material id for the layer.</returns>
    public static SceneAssetId<MaterialAssetTag> Ensure(
        SceneAssetRegistry assets,
        TerrainFoliageLayer layer,
        int layerIndex = 0,
        float windStrength = 0.08f)
    {
        ArgumentNullException.ThrowIfNull(assets);
        if (layerIndex < 0 || layerIndex >= TerrainLimits.MaxFoliageLayers)
        {
            throw new TerrainException(
                FormattableString.Invariant(
                    $"Invalid foliage layer index: {layerIndex}. Expected an integer in [0, {TerrainLimits.MaxFoliageLayers - 1}]."),
                TerrainErrorCode.ValidationFailed);
        }

        TerrainValidation.ValidateFoliageLayers([layer]);
        if (!float.IsFinite(windStrength) || windStrength < 0f || windStrength > 1f)
        {
            throw new TerrainException(
                FormattableString.Invariant(
                    $"Invalid foliage wind strength: {windStrength}. Expected a value in [0, 1]."),
                TerrainErrorCode.ValidationFailed);
        }

        SceneAssetId<ShaderAssetTag> shaderId = assets.CreateId<ShaderAssetTag>(ShaderName);
        if (!assets.Shaders.Contains(shaderId))
        {
            assets.Shaders.Register(CreateShader(shaderId));
        }

        SceneAssetId<TextureAssetTag> cardTextureId = EnsureCardTexture(assets);
        SceneAssetId<MaterialAssetTag> materialId = assets.CreateId<MaterialAssetTag>(
            FormattableString.Invariant($"{MaterialPrefix}{layerIndex}"));
        if (!assets.Materials.Contains(materialId))
        {
            assets.Materials.Register(CreateMaterial(
                materialId,
                shaderId,
                cardTextureId,
                layer,
                windStrength));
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
                "u_Time",
                "u_WindStrength",
                "u_CardMap",
                "u_LayerTint",
                "u_LightDirection",
                "u_LightColor",
                "u_LightIntensity",
                "u_AmbientLight",
            ],
            attributes: attributes);
    }

    private static SceneAssetId<TextureAssetTag> EnsureCardTexture(SceneAssetRegistry assets)
    {
        SceneAssetId<TextureAssetTag> id = assets.CreateId<TextureAssetTag>(CardTextureName);
        if (!assets.Textures.Contains(id))
        {
            assets.Textures.Register(new SceneTextureDefinition(
                id,
                new SceneTextureData(new byte[] { 255, 255, 255, 255 }),
                SceneTextureFormat.Rgba8,
                width: 1,
                height: 1,
                generateMipmaps: false));
        }

        return id;
    }

    private static SceneMaterialDefinition CreateMaterial(
        SceneAssetId<MaterialAssetTag> materialId,
        SceneAssetId<ShaderAssetTag> shaderId,
        SceneAssetId<TextureAssetTag> cardTextureId,
        TerrainFoliageLayer layer,
        float windStrength)
    {
        (float r, float g, float b) = ParseTint(layer.TintHex, (0.32f, 0.6f, 0.28f));
        var surface = new SceneMaterialSurface
        {
            Albedo = new Vec4(r, g, b, 1f),
            Roughness = 0.8f,
            Metallic = 0f,
            AlphaMode = SceneMaterialAlphaMode.Mask,
        };
        var uniforms = new Dictionary<string, SceneUniformValue>(StringComparer.Ordinal)
        {
            ["u_WindStrength"] = SceneUniformValue.FromFloat(windStrength),
            ["u_LayerTint"] = SceneUniformValue.FromVec3(new Vec3(r, g, b)),
        };
        var textureUniforms = new Dictionary<string, SceneMaterialTextureBinding>(StringComparer.Ordinal)
        {
            ["u_CardMap"] = new SceneMaterialTextureBinding(cardTextureId),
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
}
