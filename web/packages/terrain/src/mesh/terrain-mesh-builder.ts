import { EPSILON } from '@axrone/numeric';
import type { TerrainDescriptor, TerrainMeshData } from '../types';
import { validateTerrainDescriptor } from '../types';
import { TerrainError, TerrainErrorCode } from '../errors';
import type { TerrainHeightmap } from '../heightmap/terrain-heightmap';

/**
 * Builds an origin-centered grid mesh from a normalized heightmap. Vertex Y
 * values are scaled by `descriptor.maxHeight`; normals are derived with
 * central differences over the world-space grid. Triangles wind
 * counter-clockwise when viewed from +Y.
 */
export const buildTerrainMesh = (
    heightmap: TerrainHeightmap,
    descriptor: TerrainDescriptor
): TerrainMeshData => {
    validateTerrainDescriptor(descriptor);

    const resolution = descriptor.resolution;
    if (heightmap.resolution !== resolution) {
        throw new TerrainError(
            `Heightmap resolution ${heightmap.resolution} does not match descriptor resolution ${resolution}.`,
            TerrainErrorCode.HEIGHTMAP_SIZE_MISMATCH,
            { heightmapResolution: heightmap.resolution, descriptorResolution: resolution }
        );
    }

    const { width, length, maxHeight } = descriptor;
    const heights = heightmap.heights;
    const vertexCount = resolution * resolution;
    const cellCount = (resolution - 1) * (resolution - 1);
    const triangleCount = cellCount * 2;

    const positions = new Float32Array(vertexCount * 3);
    const normals = new Float32Array(vertexCount * 3);
    const uvs = new Float32Array(vertexCount * 2);
    const indices: Uint16Array | Uint32Array = vertexCount <= 65536
        ? new Uint16Array(triangleCount * 3)
        : new Uint32Array(triangleCount * 3);

    const stepX = width / (resolution - 1);
    const stepZ = length / (resolution - 1);
    const lastIndex = resolution - 1;

    for (let gridZ = 0; gridZ < resolution; gridZ += 1) {
        const v = gridZ / lastIndex;
        const worldZ = (v - 0.5) * length;

        for (let gridX = 0; gridX < resolution; gridX += 1) {
            const u = gridX / lastIndex;
            const vertexIndex = gridZ * resolution + gridX;
            const positionOffset = vertexIndex * 3;

            positions[positionOffset] = (u - 0.5) * width;
            positions[positionOffset + 1] = heights[vertexIndex]! * maxHeight;
            positions[positionOffset + 2] = worldZ;

            uvs[vertexIndex * 2] = u;
            uvs[vertexIndex * 2 + 1] = v;

            // Central differences with edge clamping, in world units.
            const leftX = gridX > 0 ? gridX - 1 : 0;
            const rightX = gridX < lastIndex ? gridX + 1 : lastIndex;
            const nearZ = gridZ > 0 ? gridZ - 1 : 0;
            const farZ = gridZ < lastIndex ? gridZ + 1 : lastIndex;

            const slopeX =
                ((heights[gridZ * resolution + rightX]! - heights[gridZ * resolution + leftX]!) *
                    maxHeight) /
                ((rightX - leftX) * stepX);
            const slopeZ =
                ((heights[farZ * resolution + gridX]! - heights[nearZ * resolution + gridX]!) *
                    maxHeight) /
                ((farZ - nearZ) * stepZ);

            const inverseMagnitude =
                1 / Math.max(Math.sqrt(slopeX * slopeX + 1 + slopeZ * slopeZ), EPSILON);
            normals[positionOffset] = -slopeX * inverseMagnitude;
            normals[positionOffset + 1] = inverseMagnitude;
            normals[positionOffset + 2] = -slopeZ * inverseMagnitude;
        }
    }

    let indexOffset = 0;
    for (let cellZ = 0; cellZ < lastIndex; cellZ += 1) {
        for (let cellX = 0; cellX < lastIndex; cellX += 1) {
            const topLeft = cellZ * resolution + cellX;
            const topRight = topLeft + 1;
            const bottomLeft = topLeft + resolution;
            const bottomRight = bottomLeft + 1;

            indices[indexOffset] = topLeft;
            indices[indexOffset + 1] = bottomLeft;
            indices[indexOffset + 2] = topRight;
            indices[indexOffset + 3] = topRight;
            indices[indexOffset + 4] = bottomLeft;
            indices[indexOffset + 5] = bottomRight;
            indexOffset += 6;
        }
    }

    return Object.freeze({
        positions,
        normals,
        uvs,
        indices,
        vertexCount,
        triangleCount,
    });
};

export type TerrainMeshRegionPatch =
    | {
          readonly localX: number;
          readonly localZ: number;
          readonly radius: number;
      }
    | {
          readonly minX: number;
          readonly maxX: number;
          readonly minZ: number;
          readonly maxZ: number;
      };

export interface TerrainMeshRegionUpdate {
    readonly minX: number;
    readonly maxX: number;
    readonly minZ: number;
    readonly maxZ: number;
    /** Starting float index in `positions` / `normals` for contiguous GPU sub-upload. */
    readonly start: number;
    /** Number of floats covering `[minZ..maxZ]` rows inclusively. */
    readonly count: number;
}

/**
 * Incrementally updates vertex Y positions and central-difference normals
 * inside a dirty region (brush footprint or grid box), including the 1-vertex
 * halo required for seamless normals. Output is bit-identical to `buildTerrainMesh`.
 */
export const updateTerrainMeshRegion = (
    mesh: { readonly positions: Float32Array; readonly normals: Float32Array },
    heights: ArrayLike<number>,
    descriptor: TerrainDescriptor,
    patch: TerrainMeshRegionPatch
): TerrainMeshRegionUpdate => {
    validateTerrainDescriptor(descriptor);
    const { resolution: n, width, length, maxHeight } = descriptor;
    if (heights.length !== n * n) {
        throw new TerrainError(
            `Height buffer length ${heights.length} does not match descriptor resolution ${n}.`,
            TerrainErrorCode.HEIGHTMAP_SIZE_MISMATCH
        );
    }

    const last = n - 1;
    const stepX = width / last;
    const stepZ = length / last;

    let x0: number;
    let x1: number;
    let z0: number;
    let z1: number;
    if ('radius' in patch) {
        const cx = (patch.localX + width * 0.5) / stepX;
        const cz = (patch.localZ + length * 0.5) / stepZ;
        x0 = Math.max(0, Math.floor(cx - patch.radius / stepX) - 1);
        x1 = Math.min(last, Math.ceil(cx + patch.radius / stepX) + 1);
        z0 = Math.max(0, Math.floor(cz - patch.radius / stepZ) - 1);
        z1 = Math.min(last, Math.ceil(cz + patch.radius / stepZ) + 1);
    } else {
        x0 = Math.max(0, Math.floor(patch.minX) - 1);
        x1 = Math.min(last, Math.ceil(patch.maxX) + 1);
        z0 = Math.max(0, Math.floor(patch.minZ) - 1);
        z1 = Math.min(last, Math.ceil(patch.maxZ) + 1);
    }

    const { positions, normals } = mesh;
    for (let gridZ = z0; gridZ <= z1; gridZ += 1) {
        const nearZ = gridZ > 0 ? gridZ - 1 : 0;
        const farZ = gridZ < last ? gridZ + 1 : last;
        for (let gridX = x0; gridX <= x1; gridX += 1) {
            const leftX = gridX > 0 ? gridX - 1 : 0;
            const rightX = gridX < last ? gridX + 1 : last;
            const vertexIndex = gridZ * n + gridX;
            const offset = vertexIndex * 3;

            positions[offset + 1] = heights[vertexIndex]! * maxHeight;

            const slopeX =
                ((heights[gridZ * n + rightX]! - heights[gridZ * n + leftX]!) * maxHeight) /
                ((rightX - leftX) * stepX);
            const slopeZ =
                ((heights[farZ * n + gridX]! - heights[nearZ * n + gridX]!) * maxHeight) /
                ((farZ - nearZ) * stepZ);

            const inv = 1 / Math.max(Math.sqrt(slopeX * slopeX + 1 + slopeZ * slopeZ), EPSILON);
            normals[offset] = -slopeX * inv;
            normals[offset + 1] = inv;
            normals[offset + 2] = -slopeZ * inv;
        }
    }

    const start = (z0 * n + x0) * 3;
    const count = (z1 * n + x1 + 1) * 3 - start;
    return { minX: x0, maxX: x1, minZ: z0, maxZ: z1, start, count };
};
