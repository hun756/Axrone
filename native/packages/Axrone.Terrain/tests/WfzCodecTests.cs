using System.Text.Json;

namespace Axrone.Terrain.Tests;

public sealed class WfzCodecTests
{
    [Fact]
    public void Uniform_Terrain_Collapses_To_18_Bytes()
    {
        const int resolution = 513;
        var heights = new float[resolution * resolution];
        Array.Fill(heights, 0.25f);

        byte[] packet = WfzCodec.Encode(heights, resolution);
        Assert.Equal(WfzCodec.HeaderBytes + 2, packet.Length);
        Assert.True(WfzCodec.IsPayload(packet));

        WfzHeader header = WfzCodec.ReadHeader(packet);
        Assert.True(header.IsUniform);
        Assert.Equal(resolution, header.Resolution);

        float[] decoded = WfzCodec.Decode(packet, out int decodedResolution);
        Assert.Equal(resolution, decodedResolution);
        Assert.InRange(decoded[0], 0.249f, 0.251f);
        Assert.InRange(decoded[^1], 0.249f, 0.251f);
    }

    [Fact]
    public void RoundTrips_Noise_Heightmap_With_Strong_Compression()
    {
        const int resolution = 257;
        var descriptor = new TerrainDescriptor(200f, 200f, 40f, resolution);
        TerrainHeightmap heightmap = TerrainNoiseGenerator.Generate(
            descriptor,
            new TerrainNoiseOptions { Seed = 42, Frequency = 0.015f, Octaves = 4 });

        int legacyBase64Bytes = TerrainHeightCodec.Encode(heightmap.Heights).Length;
        byte[] wfzBytes = WfzCodec.Encode(heightmap.Heights, resolution, compress: true);
        float[] decoded = WfzCodec.Decode(wfzBytes, out int decodedResolution);

        Assert.Equal(resolution, decodedResolution);

        var maxError = 0f;
        for (var i = 0; i < heightmap.Heights.Length; i++)
        {
            float diff = MathF.Abs(decoded[i] - heightmap.Heights[i]);
            if (diff > maxError)
            {
                maxError = diff;
            }
        }

        Assert.True(maxError <= (1f / 65535f) + 1e-6f);
        Assert.True(wfzBytes.Length < legacyBase64Bytes * 0.5);
    }

    [Fact]
    public void Rejects_Corrupted_Header_And_Version()
    {
        Assert.False(WfzCodec.IsPayload([1, 2, 3, 4]));
        Assert.Throws<TerrainException>(() => WfzCodec.ReadHeader(new byte[20]));

        byte[] packet = WfzCodec.Encode(new float[33 * 33], 33);
        packet[4] = 99;
        TerrainException error = Assert.Throws<TerrainException>(() => WfzCodec.ReadHeader(packet));
        Assert.Equal(TerrainErrorCode.SourceDecodeFailed, error.Code);
    }

    [Fact]
    public void Decodes_WebGoldenFixture_AndReproducesEncodedBytes()
    {
        string fixturePath = Path.Combine(AppContext.BaseDirectory, "Fixtures", "web-wfz1-golden.json");
        using JsonDocument fixture = JsonDocument.Parse(File.ReadAllText(fixturePath));
        JsonElement root = fixture.RootElement;
        int resolution = root.GetProperty("resolution").GetInt32();
        byte[] gradient = Convert.FromBase64String(root.GetProperty("gradientBase64").GetString()!);
        byte[] uniform = Convert.FromBase64String(root.GetProperty("uniformBase64").GetString()!);
        JsonElement samples = root.GetProperty("gradientSamples");

        WfzHeader header = WfzCodec.ReadHeader(gradient);
        Assert.Equal(WfzCodec.Version, header.Version);
        Assert.Equal(resolution, header.Resolution);
        Assert.True(header.IsCompressed);
        Assert.False(header.IsUniform);
        Assert.Equal(33 * 33 * 2, header.RawBytes);

        float[] heights = WfzCodec.Decode(gradient, out int decodedResolution);
        Assert.Equal(resolution, decodedResolution);
        int[] sampleIndices = [0, 1, 2, 33, 561, 1088];
        for (var i = 0; i < sampleIndices.Length; i++)
        {
            float expected = samples[i].GetSingle();
            Assert.InRange(heights[sampleIndices[i]], expected - 1e-6f, expected + 1e-6f);
        }

        byte[] reencoded = WfzCodec.Encode(heights, resolution);
        Assert.True(WfzCodec.IsPayload(reencoded));
        float[] redecoded = WfzCodec.Decode(reencoded, out int redecodedResolution);
        Assert.Equal(resolution, redecodedResolution);
        Assert.Equal(heights.Length, redecoded.Length);
        for (var i = 0; i < heights.Length; i++)
        {
            Assert.InRange(redecoded[i], heights[i] - 1e-6f, heights[i] + 1e-6f);
        }

        WfzHeader uniformHeader = WfzCodec.ReadHeader(uniform);
        Assert.True(uniformHeader.IsUniform);
        Assert.Equal(resolution, uniformHeader.Resolution);
        float[] uniformHeights = WfzCodec.Decode(uniform, out _);
        Assert.All(uniformHeights, value => Assert.InRange(value, 0.249f, 0.251f));
        byte[] reencodedUniform = WfzCodec.Encode(uniformHeights, resolution);
        Assert.True(WfzCodec.ReadHeader(reencodedUniform).IsUniform);
        Assert.Equal(WfzCodec.HeaderBytes + 2, reencodedUniform.Length);
    }
}
