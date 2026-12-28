import { TerrainError, TerrainErrorCode } from '../errors';
import { isTerrainResolution, type TerrainResolution } from '../types';

/**
 * Axrone `.wfz` (WorldField Zipped) v1 binary heightfield codec.
 *
 * Wire format (16-byte little-endian header):
 * - 0..3:  ASCII magic "WFZ1"
 * - 4:     uint8 version (1)
 * - 5:     uint8 flags (bit 0 = deflate-raw compressed, bit 1 = uniform constant height)
 * - 6..7:  uint16 resolution (33, 65, 129, 257, 513)
 * - 8..11: uint32 raw byte length (resolution * resolution * 2)
 * - 12..15: uint32 payload byte length
 *
 * Non-uniform grids apply a 2D clamped-gradient predictor (left + up - diag),
 * ZigZag residual encoding, and byte-plane splitting (all high bytes then all
 * low bytes) before optional native `CompressionStream('deflate-raw')`.
 *
 * Byte-for-byte compatible with `Axrone.Terrain.WfzCodec` in native C# (NativeAOT).
 */
export const WFZ_MAGIC = [0x57, 0x46, 0x5a, 0x31] as const; // "WFZ1"
export const WFZ_VERSION = 1;
export const WFZ_HEADER_BYTES = 16;
export const WFZ_FLAG_COMPRESSED = 1 << 0;
export const WFZ_FLAG_UNIFORM = 1 << 1;

const QUANTIZATION_MAX = 0xffff;

export interface WfzEncodeOptions {
    /** Use built-in `CompressionStream('deflate-raw')` when available. Defaults to `true`. */
    readonly compress?: boolean;
}

export interface WfzHeader {
    readonly version: number;
    readonly flags: number;
    readonly resolution: TerrainResolution;
    readonly rawBytes: number;
    readonly payloadBytes: number;
    readonly isCompressed: boolean;
    readonly isUniform: boolean;
}

const zigzagEncode16 = (signed: number): number => {
    // Wrap to signed 16-bit [-32768, 32767]
    const wrapped = (signed << 16) >> 16;
    return ((wrapped << 1) ^ (wrapped >> 15)) & 0xffff;
};

const zigzagDecode16 = (encoded: number): number => {
    return ((encoded >>> 1) ^ -(encoded & 1)) << 16 >> 16;
};

const predictHeight = (
    quantized: Uint16Array,
    resolution: number,
    x: number,
    z: number
): number => {
    if (z === 0 && x === 0) return 0;
    if (z === 0) return quantized[x - 1]!;
    if (x === 0) return quantized[(z - 1) * resolution]!;
    const left = quantized[z * resolution + x - 1]!;
    const up = quantized[(z - 1) * resolution + x]!;
    const diag = quantized[(z - 1) * resolution + x - 1]!;
    const pred = left + up - diag;
    return pred < 0 ? 0 : pred > QUANTIZATION_MAX ? QUANTIZATION_MAX : pred;
};

const transformToPlanes = (quantized: Uint16Array, resolution: number): Uint8Array => {
    const count = resolution * resolution;
    const planes = new Uint8Array(count * 2);

    for (let z = 0; z < resolution; z += 1) {
        const rowOffset = z * resolution;
        for (let x = 0; x < resolution; x += 1) {
            const index = rowOffset + x;
            const pred = predictHeight(quantized, resolution, x, z);
            const residual = zigzagEncode16(quantized[index]! - pred);
            planes[index] = (residual >> 8) & 0xff; // MSB plane
            planes[count + index] = residual & 0xff; // LSB plane
        }
    }

    return planes;
};

const reconstructFromPlanes = (planes: Uint8Array, resolution: number): Float32Array => {
    const count = resolution * resolution;
    const quantized = new Uint16Array(count);
    const heights = new Float32Array(count);

    for (let z = 0; z < resolution; z += 1) {
        const rowOffset = z * resolution;
        for (let x = 0; x < resolution; x += 1) {
            const index = rowOffset + x;
            const encoded = (planes[index]! << 8) | planes[count + index]!;
            const delta = zigzagDecode16(encoded);
            const pred = predictHeight(quantized, resolution, x, z);
            const value = (pred + delta) & 0xffff;
            quantized[index] = value;
            heights[index] = value / QUANTIZATION_MAX;
        }
    }

    return heights;
};

const writeHeader = (
    buffer: Uint8Array,
    flags: number,
    resolution: number,
    rawBytes: number,
    payloadBytes: number
): void => {
    buffer[0] = WFZ_MAGIC[0];
    buffer[1] = WFZ_MAGIC[1];
    buffer[2] = WFZ_MAGIC[2];
    buffer[3] = WFZ_MAGIC[3];
    const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
    view.setUint8(4, WFZ_VERSION);
    view.setUint8(5, flags);
    view.setUint16(6, resolution, true);
    view.setUint32(8, rawBytes, true);
    view.setUint32(12, payloadBytes, true);
};

/** Inspects a `.wfz` binary header without allocating or decompressing the payload. */
export const readWfzHeader = (bytes: Uint8Array): WfzHeader => {
    if (bytes.byteLength < WFZ_HEADER_BYTES) {
        throw new TerrainError(
            `WFZ payload too short: ${bytes.byteLength} bytes.`,
            TerrainErrorCode.SOURCE_DECODE_FAILED
        );
    }

    if (
        bytes[0] !== WFZ_MAGIC[0] ||
        bytes[1] !== WFZ_MAGIC[1] ||
        bytes[2] !== WFZ_MAGIC[2] ||
        bytes[3] !== WFZ_MAGIC[3]
    ) {
        throw new TerrainError(
            'WFZ payload is missing the expected WFZ1 magic header.',
            TerrainErrorCode.SOURCE_DECODE_FAILED
        );
    }

    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const version = view.getUint8(4);
    if (version !== WFZ_VERSION) {
        throw new TerrainError(
            `Unsupported WFZ version: ${version}.`,
            TerrainErrorCode.SOURCE_DECODE_FAILED,
            { version }
        );
    }

    const flags = view.getUint8(5);
    const resolution = view.getUint16(6, true);
    if (!isTerrainResolution(resolution)) {
        throw new TerrainError(
            `Invalid WFZ resolution: ${resolution}.`,
            TerrainErrorCode.INVALID_RESOLUTION,
            { resolution }
        );
    }

    const rawBytes = view.getUint32(8, true);
    const payloadBytes = view.getUint32(12, true);
    return Object.freeze({
        version,
        flags,
        resolution,
        rawBytes,
        payloadBytes,
        isCompressed: (flags & WFZ_FLAG_COMPRESSED) !== 0,
        isUniform: (flags & WFZ_FLAG_UNIFORM) !== 0,
    });
};

const runDeflateRaw = async (input: Uint8Array, decompress: boolean): Promise<Uint8Array> => {
    const streamCtor = decompress ? globalThis.DecompressionStream : globalThis.CompressionStream;
    if (typeof streamCtor !== 'function') {
        throw new TerrainError(
            'Native CompressionStream/DecompressionStream is unavailable in this runtime.',
            TerrainErrorCode.SOURCE_DECODE_FAILED
        );
    }

    const transform = new streamCtor('deflate-raw');
    const writer = transform.writable.getWriter();
    const reader = transform.readable.getReader();

    const copy = new Uint8Array(input.byteLength);
    copy.set(input);
    const writePromise = writer.write(copy).then(() => writer.close());

    const chunks: Uint8Array[] = [];
    let totalLength = 0;
    while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        if (value && value.byteLength > 0) {
            chunks.push(value);
            totalLength += value.byteLength;
        }
    }
    await writePromise;

    const output = new Uint8Array(totalLength);
    let offset = 0;
    for (const chunk of chunks) {
        output.set(chunk, offset);
        offset += chunk.byteLength;
    }
    return output;
};

const quantizeHeights = (heights: Readonly<Float32Array>): {
    quantized: Uint16Array;
    isUniform: boolean;
    firstValue: number;
} => {
    const quantized = new Uint16Array(heights.length);
    let isUniform = true;
    let firstValue = 0;

    for (let index = 0; index < heights.length; index += 1) {
        const value = heights[index]!;
        const clamped = value < 0 ? 0 : value > 1 ? 1 : value;
        const q = Math.round(clamped * QUANTIZATION_MAX);
        quantized[index] = q;
        if (index === 0) {
            firstValue = q;
        } else if (q !== firstValue) {
            isUniform = false;
        }
    }

    return { quantized, isUniform, firstValue };
};

/**
 * Encodes normalized heightmap samples into a compact `.wfz` binary payload.
 * Uniform grids collapse to an 18-byte packet regardless of resolution.
 */
export const encodeWfzHeights = async (
    heights: Readonly<Float32Array>,
    resolution: TerrainResolution,
    options: WfzEncodeOptions = {}
): Promise<Uint8Array> => {
    if (!isTerrainResolution(resolution)) {
        throw new TerrainError(
            `Invalid resolution: ${resolution}.`,
            TerrainErrorCode.INVALID_RESOLUTION,
            { resolution }
        );
    }

    const expectedCount = resolution * resolution;
    if (heights.length !== expectedCount) {
        throw new TerrainError(
            `Expected ${expectedCount} height samples for resolution ${resolution}, received ${heights.length}.`,
            TerrainErrorCode.HEIGHTMAP_SIZE_MISMATCH,
            { resolution, expectedCount, actualCount: heights.length }
        );
    }

    const rawBytes = expectedCount * 2;
    const { quantized, isUniform, firstValue } = quantizeHeights(heights);

    if (isUniform) {
        const packet = new Uint8Array(WFZ_HEADER_BYTES + 2);
        writeHeader(packet, WFZ_FLAG_UNIFORM, resolution, rawBytes, 2);
        const view = new DataView(packet.buffer, packet.byteOffset, packet.byteLength);
        view.setUint16(WFZ_HEADER_BYTES, firstValue, true);
        return packet;
    }

    const planes = transformToPlanes(quantized, resolution);
    const shouldCompress = options.compress ?? typeof globalThis.CompressionStream === 'function';
    let payload = planes;
    let flags = 0;

    if (shouldCompress && typeof globalThis.CompressionStream === 'function') {
        const compressed = await runDeflateRaw(planes, false);
        if (compressed.byteLength < planes.byteLength) {
            payload = compressed;
            flags |= WFZ_FLAG_COMPRESSED;
        }
    }

    const packet = new Uint8Array(WFZ_HEADER_BYTES + payload.byteLength);
    writeHeader(packet, flags, resolution, rawBytes, payload.byteLength);
    packet.set(payload, WFZ_HEADER_BYTES);
    return packet;
};

/** Decodes a `.wfz` binary payload back into normalized height samples. */
export const decodeWfzHeights = async (
    bytes: Uint8Array
): Promise<{ resolution: TerrainResolution; heights: Float32Array; header: WfzHeader }> => {
    const header = readWfzHeader(bytes);
    const expectedRawBytes = header.resolution * header.resolution * 2;
    if (header.rawBytes !== expectedRawBytes) {
        throw new TerrainError(
            `WFZ rawBytes ${header.rawBytes} does not match resolution ${header.resolution}.`,
            TerrainErrorCode.HEIGHTMAP_SIZE_MISMATCH
        );
    }

    if (bytes.byteLength < WFZ_HEADER_BYTES + header.payloadBytes) {
        throw new TerrainError(
            'WFZ payload is truncated.',
            TerrainErrorCode.SOURCE_DECODE_FAILED
        );
    }

    const payload = bytes.subarray(WFZ_HEADER_BYTES, WFZ_HEADER_BYTES + header.payloadBytes);

    if (header.isUniform) {
        if (payload.byteLength !== 2) {
            throw new TerrainError(
                'WFZ uniform payload must be exactly 2 bytes.',
                TerrainErrorCode.SOURCE_DECODE_FAILED
            );
        }
        const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
        const value = view.getUint16(0, true) / QUANTIZATION_MAX;
        const heights = new Float32Array(header.resolution * header.resolution);
        heights.fill(value);
        return { resolution: header.resolution, heights, header };
    }

    const planes = header.isCompressed ? await runDeflateRaw(payload, true) : payload;
    if (planes.byteLength !== expectedRawBytes) {
        throw new TerrainError(
            `WFZ decoded length ${planes.byteLength} does not match expected ${expectedRawBytes} bytes.`,
            TerrainErrorCode.HEIGHTMAP_SIZE_MISMATCH
        );
    }

    return {
        resolution: header.resolution,
        heights: reconstructFromPlanes(planes, header.resolution),
        header,
    };
};

/** Fast magic-byte check for `.wfz` buffers. */
export const isWfzPayload = (bytes: Uint8Array | null | undefined): boolean =>
    Boolean(
        bytes &&
            bytes.byteLength >= WFZ_HEADER_BYTES &&
            bytes[0] === WFZ_MAGIC[0] &&
            bytes[1] === WFZ_MAGIC[1] &&
            bytes[2] === WFZ_MAGIC[2] &&
            bytes[3] === WFZ_MAGIC[3]
    );
