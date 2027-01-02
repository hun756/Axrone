using System.Text;
using System.Text.Json;

namespace Axrone.Terrain;

/// <summary>Heightmap authoring source kind matching the TypeScript engine contract.</summary>
public enum TerrainSourceKind
{
    /// <summary>Uniform flat surface.</summary>
    Flat,

    /// <summary>Deterministic procedural value-noise heightmap.</summary>
    Noise,

    /// <summary>External heightmap image asset.</summary>
    Heightmap,

    /// <summary>Sculpted heightmap encoded in <c>athf1:</c> format.</summary>
    Sculpted,
}

/// <summary>
/// Versioned, portable <c>TerrainData</c> asset document matching the web engine
/// (<c>axrone.terrain/data</c> v1) and Editor <c>.terrain.json</c> format.
/// </summary>
/// <remarks>
/// Serialization uses <see cref="Utf8JsonWriter"/> and <see cref="JsonDocument"/>
/// directly so it remains 100% NativeAOT- and trimming-safe with zero reflection.
/// </remarks>
public sealed class TerrainDataDocument
{
    /// <summary>Canonical format identifier shared with web and Editor.</summary>
    public const string FormatId = "axrone.terrain/data";

    /// <summary>Current schema version.</summary>
    public const int CurrentVersion = 1;

    /// <summary>Canonical file extension for standalone terrain data assets.</summary>
    public const string FileExtension = ".terrain.json";

    /// <summary>Gets the asset format identifier.</summary>
    public string Format { get; init; } = FormatId;

    /// <summary>Gets the schema version.</summary>
    public int Version { get; init; } = CurrentVersion;

    /// <summary>Gets the heightmap source kind.</summary>
    public TerrainSourceKind Source { get; init; } = TerrainSourceKind.Noise;

    /// <summary>Gets the optional project-relative heightmap image asset path.</summary>
    public string HeightmapAsset { get; init; } = string.Empty;

    /// <summary>Gets the optional sculpted <c>athf1:</c> Base64 height payload.</summary>
    public string HeightData { get; init; } = string.Empty;

    /// <summary>Gets the terrain footprint and resolution descriptor.</summary>
    public TerrainDescriptor Descriptor { get; init; } = new(100f, 100f, 30f, 129);

    /// <summary>Gets the procedural noise generator options.</summary>
    public TerrainNoiseOptions Noise { get; init; } = new();

    /// <summary>Gets the splat texture layer definitions (max 4).</summary>
    public TerrainLayer[] Layers { get; init; } = [];

    /// <summary>Gets the splat/foliage map resolution (64, 128 or 256).</summary>
    public int SplatResolution { get; init; } = 128;

    /// <summary>Gets the optional <c>atsp1:</c> Base64 RGBA splat payload.</summary>
    public string SplatData { get; init; } = string.Empty;

    /// <summary>Gets the foliage layer definitions (max 4).</summary>
    public TerrainFoliageLayer[] FoliageLayers { get; init; } = [];

    /// <summary>Gets the optional per-layer <c>atfl1:</c> Base64 density payloads.</summary>
    public string[] FoliageData { get; init; } = [];

    /// <summary>Gets the deterministic foliage scatter PRNG seed.</summary>
    public int FoliageSeed { get; init; } = 4242;

    /// <summary>Gets the global foliage wind strength in <c>[0, 1]</c> (default: <c>0.08</c>).</summary>
    public float FoliageWindStrength { get; init; } = 0.08f;

    /// <summary>Gets the optional <c>athl1:</c> bit-packed terrain hole mask payload.</summary>
    public string HoleData { get; init; } = string.Empty;

    /// <summary>Gets the optional non-destructive <see cref="ShaperStackDocument"/> journal.</summary>
    public ShaperStackDocument? ShaperStack { get; init; }

    /// <summary>Validates all structural and semantic invariants of the document.</summary>
    /// <exception cref="TerrainException">Any field violates the terrain asset contract.</exception>
    public void Validate()
    {
        if (!string.Equals(Format, FormatId, StringComparison.Ordinal))
        {
            throw new TerrainException(
                FormattableString.Invariant($"Unsupported terrain data format: {Format}."),
                TerrainErrorCode.ValidationFailed);
        }

        if (Version != CurrentVersion)
        {
            throw new TerrainException(
                FormattableString.Invariant($"Unsupported terrain data version: {Version}."),
                TerrainErrorCode.ValidationFailed);
        }

        if (Source is < TerrainSourceKind.Flat or > TerrainSourceKind.Sculpted)
        {
            throw new TerrainException(
                FormattableString.Invariant($"Invalid terrain source kind: {Source}."),
                TerrainErrorCode.ValidationFailed);
        }

        Descriptor.Validate();
        Noise.Validate();
        TerrainLimits.AssertSplatResolution(SplatResolution);
        TerrainValidation.ValidateLayers(Layers);
        TerrainValidation.ValidateFoliageLayers(FoliageLayers);

        if (!float.IsFinite(FoliageWindStrength) || FoliageWindStrength < 0f || FoliageWindStrength > 1f)
        {
            throw new TerrainException(
                FormattableString.Invariant(
                    $"Invalid foliage wind strength: {FoliageWindStrength}. Expected a value in [0, 1]."),
                TerrainErrorCode.ValidationFailed);
        }

        if (HeightData.Length > 0 && !TerrainHeightCodec.IsPayload(HeightData))
        {
            throw new TerrainException(
                "Invalid terrain heightData payload prefix.",
                TerrainErrorCode.SourceDecodeFailed);
        }

        if (SplatData.Length > 0 && !TerrainSplatCodec.IsPayload(SplatData))
        {
            throw new TerrainException(
                "Invalid terrain splatData payload prefix.",
                TerrainErrorCode.SourceDecodeFailed);
        }

        if (FoliageData.Length > TerrainLimits.MaxFoliageLayers)
        {
            throw new TerrainException(
                FormattableString.Invariant(
                    $"Terrain supports at most {TerrainLimits.MaxFoliageLayers} foliage data payloads, received {FoliageData.Length}."),
                TerrainErrorCode.ValidationFailed);
        }

        for (var index = 0; index < FoliageData.Length; index++)
        {
            string? payload = FoliageData[index];
            if (!string.IsNullOrEmpty(payload) && !TerrainFoliageDensityCodec.IsPayload(payload))
            {
                throw new TerrainException(
                    FormattableString.Invariant($"Invalid terrain foliageData payload prefix at index {index}."),
                    TerrainErrorCode.SourceDecodeFailed);
            }
        }

        if (HoleData.Length > 0 && !TerrainHoles.IsPayload(HoleData))
        {
            throw new TerrainException(
                "Invalid terrain holeData payload prefix.",
                TerrainErrorCode.SourceDecodeFailed);
        }

        if (ShaperStack is not null &&
            (!string.Equals(ShaperStack.Format, ShaperStackDocument.FormatId, StringComparison.Ordinal) ||
             ShaperStack.Version != ShaperStackDocument.CurrentVersion))
        {
            throw new TerrainException(
                "Invalid terrain shaperStack format or version.",
                TerrainErrorCode.ValidationFailed);
        }
    }

    /// <summary>
    /// Resolves this document into a live <see cref="TerrainHeightmap"/> for
    /// sculpted, noise, or flat sources.
    /// </summary>
    /// <returns>The resolved heightmap matching <see cref="Descriptor"/>.</returns>
    public TerrainHeightmap ResolveHeightmap()
    {
        Validate();

        if (Source == TerrainSourceKind.Sculpted && TerrainHeightCodec.IsPayload(HeightData))
        {
            float[] heights = TerrainHeightCodec.Decode(HeightData, Descriptor.Resolution);
            return TerrainHeightmap.FromRawHeights(Descriptor.Resolution, heights);
        }

        if (Source == TerrainSourceKind.Noise)
        {
            return TerrainNoiseGenerator.Generate(Descriptor, Noise);
        }

        return TerrainHeightmap.CreateFlat(Descriptor.Resolution, 0f);
    }

    /// <summary>Serializes this validated document into UTF-8 JSON text.</summary>
    /// <param name="indented">Whether to format with indentation.</param>
    /// <returns>The serialized JSON payload.</returns>
    public string Serialize(bool indented = true)
    {
        Validate();

        using var stream = new MemoryStream();
        using (var writer = new Utf8JsonWriter(stream, new JsonWriterOptions { Indented = indented }))
        {
            writer.WriteStartObject();
            writer.WriteString("format", Format);
            writer.WriteNumber("version", Version);
            writer.WriteString("source", FormatSource(Source));
            writer.WriteString("heightmapAsset", HeightmapAsset);
            writer.WriteString("heightData", HeightData);

            writer.WritePropertyName("descriptor");
            writer.WriteStartObject();
            writer.WriteNumber("width", Descriptor.Width);
            writer.WriteNumber("length", Descriptor.Length);
            writer.WriteNumber("maxHeight", Descriptor.MaxHeight);
            writer.WriteNumber("resolution", Descriptor.Resolution);
            writer.WriteEndObject();

            writer.WritePropertyName("noise");
            writer.WriteStartObject();
            writer.WriteNumber("seed", Noise.Seed);
            writer.WriteNumber("frequency", Noise.Frequency);
            writer.WriteNumber("octaves", Noise.Octaves);
            writer.WriteNumber("persistence", Noise.Persistence);
            writer.WriteNumber("lacunarity", Noise.Lacunarity);
            writer.WriteNumber("offsetX", Noise.OffsetX);
            writer.WriteNumber("offsetZ", Noise.OffsetZ);
            writer.WriteEndObject();

            writer.WritePropertyName("layers");
            writer.WriteStartArray();
            for (var index = 0; index < Layers.Length; index++)
            {
                TerrainLayer layer = Layers[index];
                writer.WriteStartObject();
                writer.WriteString("id", layer.Id);
                writer.WriteString("name", layer.Name);
                writer.WriteString("textureAsset", layer.TextureAsset);
                writer.WriteNumber("tiling", layer.Tiling);
                if (!string.IsNullOrEmpty(layer.NormalTextureAsset))
                {
                    writer.WriteString("normalTextureAsset", layer.NormalTextureAsset);
                }

                if (!string.IsNullOrEmpty(layer.OrmTextureAsset))
                {
                    writer.WriteString("ormTextureAsset", layer.OrmTextureAsset);
                }

                if (!string.IsNullOrEmpty(layer.HeightTextureAsset))
                {
                    writer.WriteString("heightTextureAsset", layer.HeightTextureAsset);
                }

                if (MathF.Abs(layer.NormalStrength - 1f) > 1e-5f)
                {
                    writer.WriteNumber("normalStrength", layer.NormalStrength);
                }

                if (!string.IsNullOrEmpty(layer.TintHex))
                {
                    writer.WriteString("tintHex", layer.TintHex);
                }

                if (MathF.Abs(layer.Roughness - 0.85f) > 1e-5f)
                {
                    writer.WriteNumber("roughness", layer.Roughness);
                }

                if (MathF.Abs(layer.BlendContrast - 0.22f) > 1e-5f)
                {
                    writer.WriteNumber("blendContrast", layer.BlendContrast);
                }

                writer.WriteEndObject();
            }
            writer.WriteEndArray();

            writer.WriteNumber("splatResolution", SplatResolution);
            writer.WriteString("splatData", SplatData);

            writer.WritePropertyName("foliageLayers");
            writer.WriteStartArray();
            for (var index = 0; index < FoliageLayers.Length; index++)
            {
                TerrainFoliageLayer layer = FoliageLayers[index];
                writer.WriteStartObject();
                writer.WriteString("id", layer.Id);
                writer.WriteString("name", layer.Name);
                writer.WriteString("meshAsset", layer.MeshAsset);
                writer.WriteNumber("density", layer.Density);
                writer.WriteNumber("minScale", layer.MinScale);
                writer.WriteNumber("maxScale", layer.MaxScale);
                writer.WriteBoolean("alignToNormal", layer.AlignToNormal);
                writer.WriteNumber("maxSlopeDeg", layer.MaxSlopeDeg);
                if (!string.IsNullOrEmpty(layer.TintHex))
                {
                    writer.WriteString("tintHex", layer.TintHex);
                }

                if (MathF.Abs(layer.Lod0Distance - 45f) > 1e-5f)
                {
                    writer.WriteNumber("lod0Distance", layer.Lod0Distance);
                }

                if (MathF.Abs(layer.Lod1Distance - 110f) > 1e-5f)
                {
                    writer.WriteNumber("lod1Distance", layer.Lod1Distance);
                }

                if (MathF.Abs(layer.CullDistance - 220f) > 1e-5f)
                {
                    writer.WriteNumber("cullDistance", layer.CullDistance);
                }

                writer.WriteEndObject();
            }
            writer.WriteEndArray();

            writer.WritePropertyName("foliageData");
            writer.WriteStartArray();
            for (var index = 0; index < FoliageData.Length; index++)
            {
                writer.WriteStringValue(FoliageData[index] ?? string.Empty);
            }
            writer.WriteEndArray();

            writer.WriteNumber("foliageSeed", FoliageSeed);
            if (MathF.Abs(FoliageWindStrength - 0.08f) > 1e-5f)
            {
                writer.WriteNumber("foliageWindStrength", FoliageWindStrength);
            }

            if (HoleData.Length > 0)
            {
                writer.WriteString("holeData", HoleData);
            }

            if (ShaperStack is not null)
            {
                WriteShaperStack(writer, ShaperStack);
            }

            writer.WriteEndObject();
        }

        return Encoding.UTF8.GetString(stream.GetBuffer(), 0, (int)stream.Length);
    }

    /// <summary>Parses and validates a <see cref="TerrainDataDocument"/> from JSON text.</summary>
    /// <param name="json">JSON document string.</param>
    /// <returns>The validated document.</returns>
    /// <exception cref="TerrainException">The JSON is malformed or fails validation.</exception>
    public static TerrainDataDocument Parse(string json)
    {
        ArgumentNullException.ThrowIfNull(json);

        JsonDocument parsed;
        try
        {
            parsed = JsonDocument.Parse(json);
        }
        catch (JsonException exception)
        {
            throw new TerrainException(
                FormattableString.Invariant($"Failed to parse terrain data JSON: {exception.Message}"),
                TerrainErrorCode.SourceDecodeFailed,
                exception);
        }

        using (parsed)
        {
            JsonElement root = parsed.RootElement;
            if (root.ValueKind != JsonValueKind.Object)
            {
                throw new TerrainException(
                    "Terrain data payload must be a JSON object.",
                    TerrainErrorCode.ValidationFailed);
            }

            string format = ReadString(root, "format", string.Empty);
            int version = ReadInt32(root, "version", -1);
            TerrainSourceKind source = ParseSource(ReadString(root, "source", string.Empty));
            TerrainDescriptor descriptor = ReadDescriptor(root);
            TerrainNoiseOptions noise = ReadNoise(root);
            TerrainLayer[] layers = ReadLayers(root);
            TerrainFoliageLayer[] foliageLayers = ReadFoliageLayers(root);
            string[] foliageData = ReadStringArray(root, "foliageData");

            var document = new TerrainDataDocument
            {
                Format = format,
                Version = version,
                Source = source,
                HeightmapAsset = ReadString(root, "heightmapAsset", string.Empty),
                HeightData = ReadString(root, "heightData", string.Empty),
                Descriptor = descriptor,
                Noise = noise,
                Layers = layers,
                SplatResolution = ReadInt32(root, "splatResolution", 128),
                SplatData = ReadString(root, "splatData", string.Empty),
                FoliageLayers = foliageLayers,
                FoliageData = foliageData,
                FoliageSeed = ReadInt32(root, "foliageSeed", 4242),
                FoliageWindStrength = ReadSingle(root, "foliageWindStrength", 0.08f),
                HoleData = ReadString(root, "holeData", string.Empty),
                ShaperStack = ReadShaperStack(root),
            };

            document.Validate();
            return document;
        }
    }

    /// <summary>Attempts to parse and validate a <see cref="TerrainDataDocument"/>.</summary>
    /// <param name="json">JSON text.</param>
    /// <param name="document">Parsed document when successful.</param>
    /// <returns><see langword="true"/> when parsing and validation succeeded.</returns>
    public static bool TryParse(string? json, out TerrainDataDocument? document)
    {
        if (string.IsNullOrWhiteSpace(json))
        {
            document = null;
            return false;
        }

        try
        {
            document = Parse(json);
            return true;
        }
        catch (TerrainException)
        {
            document = null;
            return false;
        }
    }

    private static string FormatSource(TerrainSourceKind source) => source switch
    {
        TerrainSourceKind.Flat => "flat",
        TerrainSourceKind.Noise => "noise",
        TerrainSourceKind.Heightmap => "heightmap",
        TerrainSourceKind.Sculpted => "sculpted",
        _ => throw new TerrainException(
            FormattableString.Invariant($"Invalid terrain source kind: {source}."),
            TerrainErrorCode.ValidationFailed),
    };

    private static TerrainSourceKind ParseSource(string value) => value switch
    {
        "flat" => TerrainSourceKind.Flat,
        "noise" => TerrainSourceKind.Noise,
        "heightmap" => TerrainSourceKind.Heightmap,
        "sculpted" => TerrainSourceKind.Sculpted,
        _ => throw new TerrainException(
            FormattableString.Invariant($"Invalid terrain source kind: {value}."),
            TerrainErrorCode.ValidationFailed),
    };

    private static TerrainDescriptor ReadDescriptor(JsonElement root)
    {
        if (!root.TryGetProperty("descriptor", out JsonElement element) || element.ValueKind != JsonValueKind.Object)
        {
            return new TerrainDescriptor(100f, 100f, 30f, 129);
        }

        return new TerrainDescriptor(
            ReadSingle(element, "width", 100f),
            ReadSingle(element, "length", 100f),
            ReadSingle(element, "maxHeight", 30f),
            ReadInt32(element, "resolution", 129));
    }

    private static TerrainNoiseOptions ReadNoise(JsonElement root)
    {
        if (!root.TryGetProperty("noise", out JsonElement element) || element.ValueKind != JsonValueKind.Object)
        {
            return new TerrainNoiseOptions();
        }

        return new TerrainNoiseOptions
        {
            Seed = ReadUInt64(element, "seed", 1337),
            Frequency = ReadSingle(element, "frequency", 0.02f),
            Octaves = ReadInt32(element, "octaves", 4),
            Persistence = ReadSingle(element, "persistence", 0.5f),
            Lacunarity = ReadSingle(element, "lacunarity", 2f),
            OffsetX = ReadSingle(element, "offsetX", 0f),
            OffsetZ = ReadSingle(element, "offsetZ", 0f),
        };
    }

    private static TerrainLayer[] ReadLayers(JsonElement root)
    {
        if (!root.TryGetProperty("layers", out JsonElement array) || array.ValueKind != JsonValueKind.Array)
        {
            return [];
        }

        var result = new List<TerrainLayer>(Math.Min(array.GetArrayLength(), TerrainLimits.MaxLayers));
        foreach (JsonElement entry in array.EnumerateArray())
        {
            if (entry.ValueKind != JsonValueKind.Object)
            {
                throw new TerrainException("Invalid terrain layer entry.", TerrainErrorCode.ValidationFailed);
            }

            result.Add(new TerrainLayer
            {
                Id = ReadString(entry, "id", string.Empty),
                Name = ReadString(entry, "name", string.Empty),
                TextureAsset = ReadString(entry, "textureAsset", string.Empty),
                Tiling = ReadSingle(entry, "tiling", 8f),
                NormalTextureAsset = ReadString(entry, "normalTextureAsset", string.Empty),
                OrmTextureAsset = ReadString(entry, "ormTextureAsset", string.Empty),
                HeightTextureAsset = ReadString(entry, "heightTextureAsset", string.Empty),
                NormalStrength = ReadSingle(entry, "normalStrength", 1f),
                TintHex = ReadString(entry, "tintHex", string.Empty),
                Roughness = ReadSingle(entry, "roughness", 0.85f),
                BlendContrast = ReadSingle(entry, "blendContrast", 0.22f),
            });
        }

        return [.. result];
    }

    private static TerrainFoliageLayer[] ReadFoliageLayers(JsonElement root)
    {
        if (!root.TryGetProperty("foliageLayers", out JsonElement array) || array.ValueKind != JsonValueKind.Array)
        {
            return [];
        }

        var result = new List<TerrainFoliageLayer>(Math.Min(array.GetArrayLength(), TerrainLimits.MaxFoliageLayers));
        foreach (JsonElement entry in array.EnumerateArray())
        {
            if (entry.ValueKind != JsonValueKind.Object)
            {
                throw new TerrainException("Invalid terrain foliage layer entry.", TerrainErrorCode.ValidationFailed);
            }

            result.Add(new TerrainFoliageLayer
            {
                Id = ReadString(entry, "id", string.Empty),
                Name = ReadString(entry, "name", string.Empty),
                MeshAsset = ReadString(entry, "meshAsset", string.Empty),
                Density = ReadSingle(entry, "density", 0.5f),
                MinScale = ReadSingle(entry, "minScale", 0.8f),
                MaxScale = ReadSingle(entry, "maxScale", 1.4f),
                AlignToNormal = ReadBoolean(entry, "alignToNormal", false),
                MaxSlopeDeg = ReadSingle(entry, "maxSlopeDeg", 45f),
                TintHex = ReadString(entry, "tintHex", string.Empty),
                Lod0Distance = ReadSingle(entry, "lod0Distance", 45f),
                Lod1Distance = ReadSingle(entry, "lod1Distance", 110f),
                CullDistance = ReadSingle(entry, "cullDistance", 220f),
            });
        }

        return [.. result];
    }

    private static string[] ReadStringArray(JsonElement root, string name)
    {
        if (!root.TryGetProperty(name, out JsonElement array) || array.ValueKind != JsonValueKind.Array)
        {
            return [];
        }

        var result = new string[array.GetArrayLength()];
        var index = 0;
        foreach (JsonElement entry in array.EnumerateArray())
        {
            result[index++] = entry.ValueKind == JsonValueKind.String ? entry.GetString() ?? string.Empty : string.Empty;
        }

        return result;
    }

    private static string ReadString(JsonElement obj, string name, string fallback) =>
        obj.TryGetProperty(name, out JsonElement element) && element.ValueKind == JsonValueKind.String
            ? element.GetString() ?? fallback
            : fallback;

    private static int ReadInt32(JsonElement obj, string name, int fallback) =>
        obj.TryGetProperty(name, out JsonElement element) && element.TryGetInt32(out int value)
            ? value
            : fallback;

    private static ulong ReadUInt64(JsonElement obj, string name, ulong fallback) =>
        obj.TryGetProperty(name, out JsonElement element) && element.TryGetUInt64(out ulong value)
            ? value
            : fallback;

    private static float ReadSingle(JsonElement obj, string name, float fallback) =>
        obj.TryGetProperty(name, out JsonElement element) && element.TryGetSingle(out float value)
            ? value
            : fallback;

    private static bool ReadBoolean(JsonElement obj, string name, bool fallback) =>
        obj.TryGetProperty(name, out JsonElement element) && element.ValueKind is JsonValueKind.True or JsonValueKind.False
            ? element.GetBoolean()
            : fallback;

    private static void WriteShaperStack(Utf8JsonWriter writer, ShaperStackDocument stack)
    {
        writer.WritePropertyName("shaperStack");
        writer.WriteStartObject();
        writer.WriteString("format", stack.Format);
        writer.WriteNumber("version", stack.Version);
        writer.WriteNumber("baseHeight", stack.BaseHeight);
        writer.WritePropertyName("ops");
        writer.WriteStartArray();
        for (var i = 0; i < stack.Ops.Count; i++)
        {
            ShaperOp op = stack.Ops[i];
            writer.WriteStartObject();
            writer.WriteString("id", op.Id);
            writer.WriteBoolean("enabled", op.Enabled);
            writer.WriteNumber("opacity", op.Opacity);
            writer.WriteString("blend", FormatShaperBlend(op.Blend));
            switch (op)
            {
                case ShaperNoiseOp noiseOp:
                    writer.WriteString("kind", "noise");
                    writer.WritePropertyName("noise");
                    writer.WriteStartObject();
                    writer.WriteNumber("seed", noiseOp.Noise.Seed);
                    writer.WriteNumber("frequency", noiseOp.Noise.Frequency);
                    writer.WriteNumber("octaves", noiseOp.Noise.Octaves);
                    writer.WriteNumber("persistence", noiseOp.Noise.Persistence);
                    writer.WriteNumber("lacunarity", noiseOp.Noise.Lacunarity);
                    writer.WriteNumber("offsetX", noiseOp.Noise.OffsetX);
                    writer.WriteNumber("offsetZ", noiseOp.Noise.OffsetZ);
                    writer.WriteEndObject();
                    break;
                case ShaperRadialStampOp radialOp:
                    writer.WriteString("kind", "radial");
                    writer.WriteNumber("u", radialOp.U);
                    writer.WriteNumber("v", radialOp.V);
                    writer.WriteNumber("radius", radialOp.Radius);
                    writer.WriteNumber("height", radialOp.Height);
                    writer.WriteNumber("falloff", radialOp.Falloff);
                    break;
                case ShaperFlattenPadOp padOp:
                    writer.WriteString("kind", "pad");
                    writer.WriteNumber("u", padOp.U);
                    writer.WriteNumber("v", padOp.V);
                    writer.WriteNumber("halfWidthU", padOp.HalfWidthU);
                    writer.WriteNumber("halfLengthV", padOp.HalfLengthV);
                    writer.WriteNumber("feather", padOp.Feather);
                    writer.WriteNumber("targetHeight", padOp.TargetHeight);
                    break;
            }
            writer.WriteEndObject();
        }
        writer.WriteEndArray();
        writer.WriteEndObject();
    }

    private static ShaperStackDocument? ReadShaperStack(JsonElement root)
    {
        if (!root.TryGetProperty("shaperStack", out JsonElement element) || element.ValueKind != JsonValueKind.Object)
        {
            return null;
        }

        string format = ReadString(element, "format", string.Empty);
        int version = ReadInt32(element, "version", -1);
        float baseHeight = ReadSingle(element, "baseHeight", 0f);
        var ops = new List<ShaperOp>();

        if (element.TryGetProperty("ops", out JsonElement opsArray) && opsArray.ValueKind == JsonValueKind.Array)
        {
            foreach (JsonElement entry in opsArray.EnumerateArray())
            {
                if (entry.ValueKind != JsonValueKind.Object)
                {
                    continue;
                }

                string kind = ReadString(entry, "kind", string.Empty);
                string id = ReadString(entry, "id", string.Empty);
                bool enabled = ReadBoolean(entry, "enabled", true);
                float opacity = ReadSingle(entry, "opacity", 1f);
                ShaperBlendMode blend = ParseShaperBlend(ReadString(entry, "blend", "add"));

                switch (kind)
                {
                    case "noise":
                        ops.Add(new ShaperNoiseOp
                        {
                            Id = id,
                            Enabled = enabled,
                            Opacity = opacity,
                            Blend = blend,
                            Noise = ReadNoise(entry),
                        });
                        break;
                    case "radial":
                        ops.Add(new ShaperRadialStampOp
                        {
                            Id = id,
                            Enabled = enabled,
                            Opacity = opacity,
                            Blend = blend,
                            U = ReadSingle(entry, "u", 0.5f),
                            V = ReadSingle(entry, "v", 0.5f),
                            Radius = ReadSingle(entry, "radius", 20f),
                            Height = ReadSingle(entry, "height", 0.25f),
                            Falloff = ReadSingle(entry, "falloff", 1f),
                        });
                        break;
                    case "pad":
                        ops.Add(new ShaperFlattenPadOp
                        {
                            Id = id,
                            Enabled = enabled,
                            Opacity = opacity,
                            Blend = blend,
                            U = ReadSingle(entry, "u", 0.5f),
                            V = ReadSingle(entry, "v", 0.5f),
                            HalfWidthU = ReadSingle(entry, "halfWidthU", 0.05f),
                            HalfLengthV = ReadSingle(entry, "halfLengthV", 0.05f),
                            Feather = ReadSingle(entry, "feather", 0.04f),
                            TargetHeight = ReadSingle(entry, "targetHeight", 0.25f),
                        });
                        break;
                }
            }
        }

        return new ShaperStackDocument
        {
            Format = format,
            Version = version,
            BaseHeight = baseHeight,
            Ops = ops,
        };
    }

    private static string FormatShaperBlend(ShaperBlendMode mode) => mode switch
    {
        ShaperBlendMode.Add => "add",
        ShaperBlendMode.Set => "set",
        ShaperBlendMode.Min => "min",
        ShaperBlendMode.Max => "max",
        _ => "add",
    };

    private static ShaperBlendMode ParseShaperBlend(string value) => value switch
    {
        "add" => ShaperBlendMode.Add,
        "set" => ShaperBlendMode.Set,
        "min" => ShaperBlendMode.Min,
        "max" => ShaperBlendMode.Max,
        _ => ShaperBlendMode.Add,
    };
}
