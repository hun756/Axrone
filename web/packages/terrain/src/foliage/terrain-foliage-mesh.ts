import { TerrainError, TerrainErrorCode } from '../errors';
import type { TerrainFoliageChunk, TerrainFoliageInstance, TerrainMeshData } from '../types';

/**
 * Batches all scattered instances of one foliage layer into a single
 * {@link TerrainMeshData}, avoiding per-instance draw calls. Positions are
 * terrain-local, matching the terrain surface mesh space.
 */

export interface TerrainFoliageSourceMesh {
    readonly positions: Float32Array;
    readonly normals: Float32Array;
    readonly uvs: Float32Array;
    readonly indices: Uint32Array;
}

/**
 * Built-in grass card: two perpendicular unit quads crossing at the origin,
 * 1 unit tall, facing outward on both sides (renderers should disable
 * backface culling for foliage).
 */
export const createTerrainFoliageCardMesh = (): TerrainFoliageSourceMesh => {
    const positions: number[] = [];
    const normals: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];

    const addQuad = (nx: number, nz: number): void => {
        // Quad duzlemi normale dik: yatay ekseni (nz, 0, -nx).
        const base = positions.length / 3;
        const halfX = nz * 0.5;
        const halfZ = -nx * 0.5;
        positions.push(
            -halfX, 0, -halfZ,
            halfX, 0, halfZ,
            halfX, 1, halfZ,
            -halfX, 1, -halfZ
        );
        for (let corner = 0; corner < 4; corner += 1) {
            normals.push(nx, 0, nz);
        }
        uvs.push(0, 1, 1, 1, 1, 0, 0, 0);
        indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
    };

    addQuad(0, 1);
    addQuad(1, 0);

    return Object.freeze({
        positions: new Float32Array(positions),
        normals: new Float32Array(normals),
        uvs: new Float32Array(uvs),
        indices: new Uint32Array(indices),
    });
};

const validateSourceMesh = (source: TerrainFoliageSourceMesh): void => {
    const vertexCount = source.positions.length / 3;
    if (
        source.positions.length % 3 !== 0 ||
        source.normals.length !== source.positions.length ||
        source.uvs.length !== vertexCount * 2 ||
        source.indices.length % 3 !== 0
    ) {
        throw new TerrainError(
            'Foliage source mesh buffers are inconsistent (positions/normals xyz triples, uvs pairs, indices triangles).',
            TerrainErrorCode.VALIDATION_FAILED,
            {
                positions: source.positions.length,
                normals: source.normals.length,
                uvs: source.uvs.length,
                indices: source.indices.length,
            }
        );
    }
};

export interface TerrainFoliageBatchOptions {
    readonly alignToNormal?: boolean;
}

export interface TerrainFoliageMatrixOptions {
    readonly alignToNormal?: boolean;
    /** Write row-major 4x4 matrices (Axrone `Mat4.data` convention) instead of column-major. */
    readonly rowMajor?: boolean;
}

export interface TerrainFoliageChunkOptions extends TerrainFoliageMatrixOptions {
    /** World-space chunk grid size in meters (default: 25). */
    readonly chunkSize?: number;
}

interface InstanceBasis {
    rx: number;
    ry: number;
    rz: number;
    ux: number;
    uy: number;
    uz: number;
    fx: number;
    fy: number;
    fz: number;
}

const resolveInstanceBasis = (
    instance: TerrainFoliageInstance,
    alignToNormal: boolean
): InstanceBasis => {
    const cos = Math.cos(instance.rotationY);
    const sin = Math.sin(instance.rotationY);

    if (!alignToNormal) {
        return {
            rx: cos,
            ry: 0,
            rz: -sin,
            ux: 0,
            uy: 1,
            uz: 0,
            fx: sin,
            fy: 0,
            fz: cos,
        };
    }

    let ux = instance.normalX ?? 0;
    let uy = instance.normalY ?? 1;
    let uz = instance.normalZ ?? 0;
    const upLen = Math.hypot(ux, uy, uz);
    if (upLen < 1e-5) {
        ux = 0;
        uy = 1;
        uz = 0;
    } else {
        ux /= upLen;
        uy /= upLen;
        uz /= upLen;
    }

    // Yawed local X reference; switch to +Z if nearly collinear with the surface normal.
    let refX = cos;
    let refY = 0;
    let refZ = -sin;
    if (Math.abs(refX * ux + refZ * uz) > 0.995) {
        refX = 0;
        refY = 0;
        refZ = 1;
    }

    // forward = normalize(cross(ref, up))
    let fx = refY * uz - refZ * uy;
    let fy = refZ * ux - refX * uz;
    let fz = refX * uy - refY * ux;
    const fLen = Math.hypot(fx, fy, fz);
    if (fLen < 1e-5) {
        fx = sin;
        fy = 0;
        fz = cos;
    } else {
        fx /= fLen;
        fy /= fLen;
        fz /= fLen;
    }

    // right = cross(up, forward)
    const rx = uy * fz - uz * fy;
    const ry = uz * fx - ux * fz;
    const rz = ux * fy - uy * fx;

    return { rx, ry, rz, ux, uy, uz, fx, fy, fz };
};

const writeInstanceMatrix = (
    target: Float32Array,
    offset: number,
    instance: TerrainFoliageInstance,
    alignToNormal: boolean,
    rowMajor: boolean
): void => {
    const b = resolveInstanceBasis(instance, alignToNormal);
    const s = instance.scale;
    const m00 = b.rx * s;
    const m10 = b.ry * s;
    const m20 = b.rz * s;
    const m01 = b.ux * s;
    const m11 = b.uy * s;
    const m21 = b.uz * s;
    const m02 = b.fx * s;
    const m12 = b.fy * s;
    const m22 = b.fz * s;

    if (rowMajor) {
        target[offset] = m00;
        target[offset + 1] = m01;
        target[offset + 2] = m02;
        target[offset + 3] = instance.x;
        target[offset + 4] = m10;
        target[offset + 5] = m11;
        target[offset + 6] = m12;
        target[offset + 7] = instance.y;
        target[offset + 8] = m20;
        target[offset + 9] = m21;
        target[offset + 10] = m22;
        target[offset + 11] = instance.z;
        target[offset + 12] = 0;
        target[offset + 13] = 0;
        target[offset + 14] = 0;
        target[offset + 15] = 1;
        return;
    }

    // Column-major (WebGL standard)
    target[offset] = m00;
    target[offset + 1] = m10;
    target[offset + 2] = m20;
    target[offset + 3] = 0;
    target[offset + 4] = m01;
    target[offset + 5] = m11;
    target[offset + 6] = m21;
    target[offset + 7] = 0;
    target[offset + 8] = m02;
    target[offset + 9] = m12;
    target[offset + 10] = m22;
    target[offset + 11] = 0;
    target[offset + 12] = instance.x;
    target[offset + 13] = instance.y;
    target[offset + 14] = instance.z;
    target[offset + 15] = 1;
};

/**
 * Packs scattered instances into a flat `Float32Array` of 4x4 transform
 * matrices for GPU instanced rendering (`drawElementsInstanced`).
 */
export const buildTerrainFoliageInstanceMatrices = (
    instances: readonly TerrainFoliageInstance[],
    options: TerrainFoliageMatrixOptions = {}
): Float32Array => {
    const alignToNormal = options.alignToNormal === true;
    const rowMajor = options.rowMajor === true;
    const matrices = new Float32Array(instances.length * 16);
    for (let index = 0; index < instances.length; index += 1) {
        writeInstanceMatrix(matrices, index * 16, instances[index]!, alignToNormal, rowMajor);
    }
    return matrices;
};

/**
 * Partitions scattered instances into spatial chunks with tight AABB bounds
 * and packed per-chunk 4x4 GPU instance matrices for frustum-culled instanced
 * rendering.
 */
export const buildTerrainFoliageInstanceChunks = (
    instances: readonly TerrainFoliageInstance[],
    options: TerrainFoliageChunkOptions = {}
): readonly TerrainFoliageChunk[] => {
    if (instances.length === 0) {
        return Object.freeze([]);
    }

    const chunkSize =
        typeof options.chunkSize === 'number' && Number.isFinite(options.chunkSize) && options.chunkSize > 0
            ? options.chunkSize
            : 25;
    const alignToNormal = options.alignToNormal === true;
    const rowMajor = options.rowMajor === true;

    const buckets = new Map<
        string,
        {
            chunkX: number;
            chunkZ: number;
            items: TerrainFoliageInstance[];
            minX: number;
            minY: number;
            minZ: number;
            maxX: number;
            maxY: number;
            maxZ: number;
        }
    >();

    for (let index = 0; index < instances.length; index += 1) {
        const inst = instances[index]!;
        const chunkX = Math.floor(inst.x / chunkSize);
        const chunkZ = Math.floor(inst.z / chunkSize);
        const key = `${chunkX}:${chunkZ}`;
        let bucket = buckets.get(key);
        if (!bucket) {
            bucket = {
                chunkX,
                chunkZ,
                items: [],
                minX: Infinity,
                minY: Infinity,
                minZ: Infinity,
                maxX: -Infinity,
                maxY: -Infinity,
                maxZ: -Infinity,
            };
            buckets.set(key, bucket);
        }

        bucket.items.push(inst);
        const pad = inst.scale;
        bucket.minX = Math.min(bucket.minX, inst.x - pad);
        bucket.minY = Math.min(bucket.minY, inst.y);
        bucket.minZ = Math.min(bucket.minZ, inst.z - pad);
        bucket.maxX = Math.max(bucket.maxX, inst.x + pad);
        bucket.maxY = Math.max(bucket.maxY, inst.y + pad);
        bucket.maxZ = Math.max(bucket.maxZ, inst.z + pad);
    }

    const chunks: TerrainFoliageChunk[] = [];
    for (const bucket of buckets.values()) {
        const matrices = new Float32Array(bucket.items.length * 16);
        for (let i = 0; i < bucket.items.length; i += 1) {
            writeInstanceMatrix(matrices, i * 16, bucket.items[i]!, alignToNormal, rowMajor);
        }
        chunks.push(
            Object.freeze({
                chunkX: bucket.chunkX,
                chunkZ: bucket.chunkZ,
                boundsMin: Object.freeze([bucket.minX, bucket.minY, bucket.minZ] as const),
                boundsMax: Object.freeze([bucket.maxX, bucket.maxY, bucket.maxZ] as const),
                instanceCount: bucket.items.length,
                matrices,
            })
        );
    }

    return Object.freeze(chunks);
};

/**
 * Expands every instance (translate/rotateY/scale) into one merged mesh.
 * Returns an empty mesh when there are no instances.
 */
export const buildTerrainFoliageBatchMesh = (
    instances: readonly TerrainFoliageInstance[],
    sourceMesh: TerrainFoliageSourceMesh = createTerrainFoliageCardMesh(),
    options: TerrainFoliageBatchOptions = {}
): TerrainMeshData => {
    validateSourceMesh(sourceMesh);

    const alignToNormal = options.alignToNormal === true;
    const sourceVertexCount = sourceMesh.positions.length / 3;
    const vertexCount = sourceVertexCount * instances.length;
    const positions = new Float32Array(vertexCount * 3);
    const normals = new Float32Array(vertexCount * 3);
    const uvs = new Float32Array(vertexCount * 2);
    const indices = new Uint32Array(sourceMesh.indices.length * instances.length);

    for (let instanceIndex = 0; instanceIndex < instances.length; instanceIndex += 1) {
        const instance = instances[instanceIndex]!;
        const b = resolveInstanceBasis(instance, alignToNormal);
        const s = instance.scale;
        const vertexOffset = instanceIndex * sourceVertexCount;

        for (let vertex = 0; vertex < sourceVertexCount; vertex += 1) {
            const sourceOffset = vertex * 3;
            const localX = sourceMesh.positions[sourceOffset]! * s;
            const localY = sourceMesh.positions[sourceOffset + 1]! * s;
            const localZ = sourceMesh.positions[sourceOffset + 2]! * s;

            const targetOffset = (vertexOffset + vertex) * 3;
            positions[targetOffset] = localX * b.rx + localY * b.ux + localZ * b.fx + instance.x;
            positions[targetOffset + 1] = localX * b.ry + localY * b.uy + localZ * b.fy + instance.y;
            positions[targetOffset + 2] = localX * b.rz + localY * b.uz + localZ * b.fz + instance.z;

            const normalX = sourceMesh.normals[sourceOffset]!;
            const normalY = sourceMesh.normals[sourceOffset + 1]!;
            const normalZ = sourceMesh.normals[sourceOffset + 2]!;
            normals[targetOffset] = normalX * b.rx + normalY * b.ux + normalZ * b.fx;
            normals[targetOffset + 1] = normalX * b.ry + normalY * b.uy + normalZ * b.fy;
            normals[targetOffset + 2] = normalX * b.rz + normalY * b.uz + normalZ * b.fz;

            const uvSource = vertex * 2;
            const uvTarget = (vertexOffset + vertex) * 2;
            uvs[uvTarget] = sourceMesh.uvs[uvSource]!;
            uvs[uvTarget + 1] = sourceMesh.uvs[uvSource + 1]!;
        }

        const indexOffset = instanceIndex * sourceMesh.indices.length;
        for (let index = 0; index < sourceMesh.indices.length; index += 1) {
            indices[indexOffset + index] = sourceMesh.indices[index]! + vertexOffset;
        }
    }

    return Object.freeze({
        positions,
        normals,
        uvs,
        indices,
        vertexCount,
        triangleCount: indices.length / 3,
    });
};
