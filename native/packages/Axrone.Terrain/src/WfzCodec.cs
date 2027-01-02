using System.Buffers.Binary;
using System.IO.Compression;

namespace Axrone.Terrain;

/// <summary>Parsed header of an Axrone <c>.wfz</c> (WorldField Zipped) v1 packet.</summary>
public readonly record struct WfzHeader(
    byte Version,
    byte Flags,
    int Resolution,
    int RawBytes,
    int PayloadBytes)
{
    /// <summary>Gets whether the payload uses <c>deflate-raw</c> compression.</summary>
    public bool IsCompressed => (Flags & WfzCodec.FlagCompressed) != 0;

    /// <summary>Gets whether the entire grid shares a single uniform height.</summary>
    public bool IsUniform => (Flags & WfzCodec.FlagUniform) != 0;
}

/// <summary>
/// Byte-for-byte compatible NativeAOT codec for Axrone <c>.wfz</c> v1 heightfields.
/// Uses a 2D clamped-gradient predictor (<c>left + up - diag</c>), ZigZag residuals,
/// MSB/LSB byte-plane splitting, and optional <see cref="DeflateStream"/> compression.
/// </summary>
public static class WfzCodec
{
    /// <summary>Header size in bytes.</summary>
    public const int HeaderBytes = 16;

    /// <summary>Binary schema version.</summary>
    public const byte Version = 1;

    /// <summary>Flag indicating raw deflate compression.</summary>
    public const byte FlagCompressed = 1 << 0;

    /// <summary>Flag indicating a single uniform quantized height (18 bytes total).</summary>
    public const byte FlagUniform = 1 << 1;

    private const int QuantizationMax = 0xFFFF;
    private static ReadOnlySpan<byte> Magic => "WFZ1"u8;

    /// <summary>Returns whether the buffer starts with the <c>WFZ1</c> magic header.</summary>
    public static bool IsPayload(ReadOnlySpan<byte> bytes) =>
        bytes.Length >= HeaderBytes && bytes[..4].SequenceEqual(Magic);

    /// <summary>Reads and validates a <c>.wfz</c> header without decompressing.</summary>
    public static WfzHeader ReadHeader(ReadOnlySpan<byte> bytes)
    {
        if (bytes.Length < HeaderBytes || !bytes[..4].SequenceEqual(Magic))
        {
            throw new TerrainException(
                "WFZ payload is missing the expected WFZ1 magic header.",
                TerrainErrorCode.SourceDecodeFailed);
        }

        byte version = bytes[4];
        if (version != Version)
        {
            throw new TerrainException(
                FormattableString.Invariant($"Unsupported WFZ version: {version}."),
                TerrainErrorCode.SourceDecodeFailed);
        }

        byte flags = bytes[5];
        int resolution = BinaryPrimitives.ReadUInt16LittleEndian(bytes.Slice(6, 2));
        TerrainLimits.AssertResolution(resolution);

        int rawBytes = BinaryPrimitives.ReadInt32LittleEndian(bytes.Slice(8, 4));
        int payloadBytes = BinaryPrimitives.ReadInt32LittleEndian(bytes.Slice(12, 4));
        return new WfzHeader(version, flags, resolution, rawBytes, payloadBytes);
    }

    /// <summary>Encodes normalized height samples into a compact <c>.wfz</c> packet.</summary>
    public static byte[] Encode(ReadOnlySpan<float> heights, int resolution, bool compress = true)
    {
        TerrainLimits.AssertResolution(resolution);
        int expectedCount = resolution * resolution;
        if (heights.Length != expectedCount)
        {
            throw new TerrainException(
                FormattableString.Invariant(
                    $"Expected {expectedCount} height samples for resolution {resolution}, received {heights.Length}."),
                TerrainErrorCode.HeightmapSizeMismatch);
        }

        int rawBytes = expectedCount * 2;
        var quantized = new ushort[expectedCount];
        var isUniform = true;
        ushort firstValue = 0;

        for (var index = 0; index < expectedCount; index++)
        {
            float clamped = TerrainMath.Clamp01(heights[index]);
            ushort q = (ushort)Math.Clamp(TerrainMath.RoundHalfUp(clamped * QuantizationMax), 0, QuantizationMax);
            quantized[index] = q;
            if (index == 0)
            {
                firstValue = q;
            }
            else if (q != firstValue)
            {
                isUniform = false;
            }
        }

        if (isUniform)
        {
            var packet = new byte[HeaderBytes + 2];
            WriteHeader(packet, FlagUniform, resolution, rawBytes, 2);
            BinaryPrimitives.WriteUInt16LittleEndian(packet.AsSpan(HeaderBytes, 2), firstValue);
            return packet;
        }

        byte[] planes = TransformToPlanes(quantized, resolution);
        byte[] payload = planes;
        byte flags = 0;

        if (compress)
        {
            byte[] compressed = DeflateCompress(planes);
            if (compressed.Length < planes.Length)
            {
                payload = compressed;
                flags |= FlagCompressed;
            }
        }

        var output = new byte[HeaderBytes + payload.Length];
        WriteHeader(output, flags, resolution, rawBytes, payload.Length);
        payload.CopyTo(output, HeaderBytes);
        return output;
    }

    /// <summary>Decodes a <c>.wfz</c> packet into normalized height samples.</summary>
    public static float[] Decode(ReadOnlySpan<byte> bytes, out int resolution)
    {
        WfzHeader header = ReadHeader(bytes);
        resolution = header.Resolution;
        int expectedRawBytes = resolution * resolution * 2;
        if (header.RawBytes != expectedRawBytes)
        {
            throw new TerrainException(
                FormattableString.Invariant(
                    $"WFZ rawBytes {header.RawBytes} does not match resolution {resolution}."),
                TerrainErrorCode.HeightmapSizeMismatch);
        }

        if (bytes.Length < HeaderBytes + header.PayloadBytes)
        {
            throw new TerrainException("WFZ payload is truncated.", TerrainErrorCode.SourceDecodeFailed);
        }

        ReadOnlySpan<byte> payload = bytes.Slice(HeaderBytes, header.PayloadBytes);

        if (header.IsUniform)
        {
            if (payload.Length != 2)
            {
                throw new TerrainException(
                    "WFZ uniform payload must be exactly 2 bytes.",
                    TerrainErrorCode.SourceDecodeFailed);
            }

            float constant = BinaryPrimitives.ReadUInt16LittleEndian(payload) / (float)QuantizationMax;
            var uniformHeights = new float[resolution * resolution];
            Array.Fill(uniformHeights, constant);
            return uniformHeights;
        }

        byte[] planes = header.IsCompressed ? DeflateDecompress(payload, expectedRawBytes) : payload.ToArray();
        if (planes.Length != expectedRawBytes)
        {
            throw new TerrainException(
                FormattableString.Invariant(
                    $"WFZ decoded length {planes.Length} does not match expected {expectedRawBytes} bytes."),
                TerrainErrorCode.HeightmapSizeMismatch);
        }

        return ReconstructFromPlanes(planes, resolution);
    }

    private static void WriteHeader(Span<byte> buffer, byte flags, int resolution, int rawBytes, int payloadBytes)
    {
        Magic.CopyTo(buffer[..4]);
        buffer[4] = Version;
        buffer[5] = flags;
        BinaryPrimitives.WriteUInt16LittleEndian(buffer.Slice(6, 2), (ushort)resolution);
        BinaryPrimitives.WriteInt32LittleEndian(buffer.Slice(8, 4), rawBytes);
        BinaryPrimitives.WriteInt32LittleEndian(buffer.Slice(12, 4), payloadBytes);
    }

    private static ushort PredictHeight(ReadOnlySpan<ushort> quantized, int resolution, int x, int z)
    {
        if (z == 0 && x == 0) return 0;
        if (z == 0) return quantized[x - 1];
        if (x == 0) return quantized[(z - 1) * resolution];
        int left = quantized[(z * resolution) + x - 1];
        int up = quantized[((z - 1) * resolution) + x];
        int diag = quantized[((z - 1) * resolution) + x - 1];
        int pred = left + up - diag;
        return (ushort)Math.Clamp(pred, 0, QuantizationMax);
    }

    private static ushort ZigZagEncode16(int signed)
    {
        short wrapped = unchecked((short)signed);
        return unchecked((ushort)((wrapped << 1) ^ (wrapped >> 15)));
    }

    private static short ZigZagDecode16(ushort encoded) =>
        unchecked((short)((encoded >> 1) ^ -(encoded & 1)));

    private static byte[] TransformToPlanes(ReadOnlySpan<ushort> quantized, int resolution)
    {
        int count = resolution * resolution;
        var planes = new byte[count * 2];

        for (var z = 0; z < resolution; z++)
        {
            int rowOffset = z * resolution;
            for (var x = 0; x < resolution; x++)
            {
                int index = rowOffset + x;
                ushort pred = PredictHeight(quantized, resolution, x, z);
                ushort residual = ZigZagEncode16(quantized[index] - pred);
                planes[index] = (byte)(residual >> 8);
                planes[count + index] = (byte)(residual & 0xFF);
            }
        }

        return planes;
    }

    private static float[] ReconstructFromPlanes(ReadOnlySpan<byte> planes, int resolution)
    {
        int count = resolution * resolution;
        var quantized = new ushort[count];
        var heights = new float[count];

        for (var z = 0; z < resolution; z++)
        {
            int rowOffset = z * resolution;
            for (var x = 0; x < resolution; x++)
            {
                int index = rowOffset + x;
                ushort encoded = (ushort)((planes[index] << 8) | planes[count + index]);
                short delta = ZigZagDecode16(encoded);
                ushort pred = PredictHeight(quantized, resolution, x, z);
                ushort value = unchecked((ushort)(pred + delta));
                quantized[index] = value;
                heights[index] = value / (float)QuantizationMax;
            }
        }

        return heights;
    }

    private static byte[] DeflateCompress(byte[] input)
    {
        using var output = new MemoryStream();
        using (var deflate = new DeflateStream(output, CompressionLevel.Optimal, leaveOpen: true))
        {
            deflate.Write(input, 0, input.Length);
        }

        return output.ToArray();
    }

    private static byte[] DeflateDecompress(ReadOnlySpan<byte> input, int expectedBytes)
    {
        using var source = new MemoryStream(input.ToArray(), writable: false);
        using var deflate = new DeflateStream(source, CompressionMode.Decompress);
        var result = new byte[expectedBytes];
        var totalRead = 0;
        while (totalRead < expectedBytes)
        {
            int read = deflate.Read(result, totalRead, expectedBytes - totalRead);
            if (read == 0)
            {
                break;
            }

            totalRead += read;
        }

        if (totalRead != expectedBytes)
        {
            throw new TerrainException(
                FormattableString.Invariant(
                    $"WFZ decompressed length {totalRead} does not match expected {expectedBytes} bytes."),
                TerrainErrorCode.HeightmapSizeMismatch);
        }

        return result;
    }
}
