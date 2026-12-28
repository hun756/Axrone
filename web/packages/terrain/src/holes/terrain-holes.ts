import { encode as encodeBytesToBase64, decode as decodeBase64ToBytes } from '@axrone/utility';
import { TerrainError, TerrainErrorCode } from '../errors';
import type { TerrainHeightmap } from '../heightmap/terrain-heightmap';
import { buildTerrainMesh } from '../mesh/terrain-mesh-builder';
import type {
    ResolvedTerrainBrushOptions,
    TerrainDescriptor,
    TerrainMeshData,
    TerrainResolution,
} from '../types';
import { isTerrainResolution, validateTerrainDescriptor } from '../types';

/**
 * Sparse per-cell Terrain Hole visibility mask for caves, tunnels, and
 * underground entrances. Cell value `1` = hole (triangles omitted), `0` = solid.
 */

/** Creates an all-solid cell hole mask for `(resolution - 1) × (resolution - 1)` cells. */
export const createTerrainHoleMask = (resolution: TerrainResolution): Uint8Array => {
    if (!isTerrainResolution(resolution)) {
        throw new TerrainError(
            `Invalid resolution: ${resolution}.`,
            TerrainErrorCode.INVALID_RESOLUTION,
            { resolution }
        );
    }
    const cells = resolution - 1;
    return new Uint8Array(cells * cells);
};

const HOLE_DATA_PREFIX = 'athl1:';

/** Checks whether a string is a versioned `athl1:` bit-packed hole mask payload. */
export const isTerrainHoleDataPayload = (value: unknown): value is string =>
    typeof value === 'string' && value.startsWith(HOLE_DATA_PREFIX);

/**
 * Bit-packs a cell hole mask (8 cells/byte) into a compact `athl1:` base64
 * string. Returns `''` (0 bytes) when no holes exist.
 */
export const encodeTerrainHoleMask = (holes: Readonly<Uint8Array>): string => {
    let anyHole = false;
    for (let i = 0; i < holes.length; i += 1) {
        if (holes[i] !== 0) {
            anyHole = true;
            break;
        }
    }
    if (!anyHole) {
        return '';
    }

    const packed = new Uint8Array(Math.ceil(holes.length / 8));
    for (let i = 0; i < holes.length; i += 1) {
        if (holes[i] !== 0) {
            packed[i >> 3]! |= 1 << (i & 7);
        }
    }
    return `${HOLE_DATA_PREFIX}${encodeBytesToBase64(packed)}`;
};

/** Decodes an `athl1:` bit-packed hole mask back into a per-cell `Uint8Array`. */
export const decodeTerrainHoleMask = (
    value: string,
    resolution: TerrainResolution
): Uint8Array => {
    if (!isTerrainResolution(resolution)) {
        throw new TerrainError(
            `Invalid resolution: ${resolution}.`,
            TerrainErrorCode.INVALID_RESOLUTION,
            { resolution }
        );
    }
    if (!value) {
        return createTerrainHoleMask(resolution);
    }
    if (!isTerrainHoleDataPayload(value)) {
        throw new TerrainError(
            'Hole mask payload is missing expected athl1: prefix.',
            TerrainErrorCode.SOURCE_DECODE_FAILED
        );
    }

    const cells = resolution - 1;
    const totalCells = cells * cells;
    const expectedBytes = Math.ceil(totalCells / 8);
    const packed = decodeBase64ToBytes(value.slice(HOLE_DATA_PREFIX.length));
    if (packed.length !== expectedBytes) {
        throw new TerrainError(
            `Hole mask byte length ${packed.length} does not match expected ${expectedBytes}.`,
            TerrainErrorCode.HEIGHTMAP_SIZE_MISMATCH
        );
    }

    const holes = new Uint8Array(totalCells);
    for (let i = 0; i < totalCells; i += 1) {
        holes[i] = (packed[i >> 3]! >> (i & 7)) & 1;
    }
    return holes;
};

/**
 * Cuts or restores terrain holes within the brush radius.
 * `erase = false` cuts a hole; `erase = true` restores solid terrain.
 */
export const applyTerrainHoleBrushStamp = (params: {
    readonly holes: Uint8Array;
    readonly descriptor: TerrainDescriptor;
    readonly brush: ResolvedTerrainBrushOptions;
    readonly localX: number;
    readonly localZ: number;
    readonly erase?: boolean;
}): boolean => {
    const { holes, descriptor, brush, localX, localZ, erase = false } = params;
    validateTerrainDescriptor(descriptor);
    const cells = descriptor.resolution - 1;
    if (holes.length !== cells * cells) {
        throw new TerrainError(
            `Hole mask length ${holes.length} does not match ${cells * cells} cells.`,
            TerrainErrorCode.HEIGHTMAP_SIZE_MISMATCH
        );
    }

    const cellW = descriptor.width / cells;
    const cellL = descriptor.length / cells;
    const radiusSq = brush.radius * brush.radius;
    const targetVal = erase ? 0 : 1;
    let changed = false;

    const cx = (localX + descriptor.width * 0.5) / cellW;
    const cz = (localZ + descriptor.length * 0.5) / cellL;
    const rx = Math.ceil(brush.radius / cellW);
    const rz = Math.ceil(brush.radius / cellL);

    const minX = Math.max(0, Math.floor(cx - rx));
    const maxX = Math.min(cells - 1, Math.ceil(cx + rx));
    const minZ = Math.max(0, Math.floor(cz - rz));
    const maxZ = Math.min(cells - 1, Math.ceil(cz + rz));

    for (let z = minZ; z <= maxZ; z += 1) {
        const wz = ((z + 0.5) / cells - 0.5) * descriptor.length;
        const dz = wz - localZ;
        for (let x = minX; x <= maxX; x += 1) {
            const wx = ((x + 0.5) / cells - 0.5) * descriptor.width;
            const dx = wx - localX;
            if (dx * dx + dz * dz > radiusSq) continue;
            const idx = z * cells + x;
            if (holes[idx] !== targetVal) {
                holes[idx] = targetVal;
                changed = true;
            }
        }
    }

    return changed;
};

/**
 * Builds terrain mesh data while omitting triangles for any cell marked as a
 * hole (`holes[cellIdx] === 1`). When no holes exist, delegates directly to
 * `buildTerrainMesh` with zero overhead.
 */
export const buildTerrainMeshWithHoles = (
    heightmap: TerrainHeightmap,
    descriptor: TerrainDescriptor,
    holes: Uint8Array | null | undefined
): TerrainMeshData => {
    const base = buildTerrainMesh(heightmap, descriptor);
    if (!holes || holes.length === 0) {
        return base;
    }

    const cells = descriptor.resolution - 1;
    if (holes.length !== cells * cells) {
        return base;
    }

    let solidCells = 0;
    for (let i = 0; i < holes.length; i += 1) {
        if (holes[i] === 0) solidCells += 1;
    }
    if (solidCells === holes.length) {
        return base;
    }

    const triangleCount = solidCells * 2;
    const indices: Uint16Array | Uint32Array =
        base.vertexCount <= 65536
            ? new Uint16Array(triangleCount * 3)
            : new Uint32Array(triangleCount * 3);

    const res = descriptor.resolution;
    let offset = 0;
    for (let z = 0; z < cells; z += 1) {
        for (let x = 0; x < cells; x += 1) {
            if (holes[z * cells + x] !== 0) continue;
            const topLeft = z * res + x;
            const topRight = topLeft + 1;
            const bottomLeft = topLeft + res;
            const bottomRight = bottomLeft + 1;
            indices[offset] = topLeft;
            indices[offset + 1] = bottomLeft;
            indices[offset + 2] = topRight;
            indices[offset + 3] = topRight;
            indices[offset + 4] = bottomLeft;
            indices[offset + 5] = bottomRight;
            offset += 6;
        }
    }

    return Object.freeze({
        positions: base.positions,
        normals: base.normals,
        uvs: base.uvs,
        indices,
        vertexCount: base.vertexCount,
        triangleCount,
    });
};
