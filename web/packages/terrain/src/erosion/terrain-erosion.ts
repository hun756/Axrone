import { createRandom } from '@axrone/random';
import { TerrainError, TerrainErrorCode } from '../errors';
import type { TerrainDescriptor } from '../types';
import { validateTerrainDescriptor } from '../types';

/**
 * Deterministic droplet-based Hydraulic Erosion and talus-angle Thermal
 * Erosion operating directly on normalized `[0, 1]` height buffers.
 *
 * Produces realistic drainage channels, ridges, and scree slopes comparable
 * to dedicated terrain authoring tools (Gaea / World Machine).
 */
export interface HydraulicErosionOptions {
    readonly seed?: number;
    /** Number of simulated rain droplets (e.g. 5_000 .. 40_000). */
    readonly droplets?: number;
    readonly maxLifetime?: number;
    readonly inertia?: number;
    readonly sedimentCapacityFactor?: number;
    readonly minSedimentCapacity?: number;
    readonly erodeSpeed?: number;
    readonly depositSpeed?: number;
    readonly evaporateSpeed?: number;
    readonly gravity?: number;
}

export interface ThermalErosionOptions {
    /** Number of relaxation iterations (e.g. 10 .. 60). */
    readonly iterations?: number;
    /** Maximum stable height delta per cell before material slips. */
    readonly talusAngleDeg?: number;
    /** Fraction of excess height moved per iteration in `(0, 0.5]`. */
    readonly strength?: number;
}

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

/** Applies deterministic droplet-based hydraulic erosion in place. */
export const applyHydraulicErosion = (
    heights: Float32Array,
    descriptor: TerrainDescriptor,
    options: HydraulicErosionOptions = {}
): void => {
    validateTerrainDescriptor(descriptor);
    const res = descriptor.resolution;
    if (heights.length !== res * res) {
        throw new TerrainError(
            `Height buffer length ${heights.length} does not match resolution ${res}.`,
            TerrainErrorCode.HEIGHTMAP_SIZE_MISMATCH
        );
    }

    const droplets = Math.max(1, Math.trunc(options.droplets ?? 12_000));
    const maxLifetime = Math.max(4, Math.trunc(options.maxLifetime ?? 32));
    const inertia = Math.max(0, Math.min(0.95, options.inertia ?? 0.08));
    const capacityFactor = Math.max(0.5, options.sedimentCapacityFactor ?? 4.0);
    const minCapacity = Math.max(1e-5, options.minSedimentCapacity ?? 0.008);
    const erodeSpeed = Math.max(0.01, Math.min(1, options.erodeSpeed ?? 0.28));
    const depositSpeed = Math.max(0.01, Math.min(1, options.depositSpeed ?? 0.28));
    const evaporateSpeed = Math.max(0.005, Math.min(0.5, options.evaporateSpeed ?? 0.02));
    const gravity = Math.max(0.5, options.gravity ?? 4.0);

    const random = createRandom(Math.trunc(options.seed ?? 1337));
    const maxCoord = res - 2;

    for (let d = 0; d < droplets; d += 1) {
        let posX = random.float() * maxCoord;
        let posZ = random.float() * maxCoord;
        let dirX = 0;
        let dirZ = 0;
        let speed = 1;
        let water = 1;
        let sediment = 0;

        for (let step = 0; step < maxLifetime; step += 1) {
            const cellX = Math.floor(posX);
            const cellZ = Math.floor(posZ);
            if (cellX < 0 || cellZ < 0 || cellX >= res - 1 || cellZ >= res - 1) break;

            const offsetX = posX - cellX;
            const offsetZ = posZ - cellZ;
            const idx = cellZ * res + cellX;

            const hNW = heights[idx]!;
            const hNE = heights[idx + 1]!;
            const hSW = heights[idx + res]!;
            const hSE = heights[idx + res + 1]!;

            const gradX = (hNE - hNW) * (1 - offsetZ) + (hSE - hSW) * offsetZ;
            const gradZ = (hSW - hNW) * (1 - offsetX) + (hSE - hNE) * offsetX;
            const height =
                hNW * (1 - offsetX) * (1 - offsetZ) +
                hNE * offsetX * (1 - offsetZ) +
                hSW * (1 - offsetX) * offsetZ +
                hSE * offsetX * offsetZ;

            dirX = dirX * inertia - gradX * (1 - inertia);
            dirZ = dirZ * inertia - gradZ * (1 - inertia);
            const len = Math.hypot(dirX, dirZ);
            if (len > 1e-6) {
                dirX /= len;
                dirZ /= len;
            } else {
                const angle = random.float() * Math.PI * 2;
                dirX = Math.cos(angle);
                dirZ = Math.sin(angle);
            }

            const newPosX = posX + dirX;
            const newPosZ = posZ + dirZ;
            const newCellX = Math.floor(newPosX);
            const newCellZ = Math.floor(newPosZ);
            if (newCellX < 0 || newCellZ < 0 || newCellX >= res - 1 || newCellZ >= res - 1) {
                break;
            }

            const nOffX = newPosX - newCellX;
            const nOffZ = newPosZ - newCellZ;
            const nIdx = newCellZ * res + newCellX;
            const newHeight =
                heights[nIdx]! * (1 - nOffX) * (1 - nOffZ) +
                heights[nIdx + 1]! * nOffX * (1 - nOffZ) +
                heights[nIdx + res]! * (1 - nOffX) * nOffZ +
                heights[nIdx + res + 1]! * nOffX * nOffZ;

            const deltaHeight = newHeight - height;
            const capacity = Math.max(-deltaHeight * speed * water * capacityFactor, minCapacity);

            if (sediment > capacity || deltaHeight > 0) {
                const amountToDeposit =
                    deltaHeight > 0
                        ? Math.min(deltaHeight, sediment)
                        : (sediment - capacity) * depositSpeed;
                sediment -= amountToDeposit;

                heights[idx] = clamp01(heights[idx]! + amountToDeposit * (1 - offsetX) * (1 - offsetZ));
                heights[idx + 1] = clamp01(heights[idx + 1]! + amountToDeposit * offsetX * (1 - offsetZ));
                heights[idx + res] = clamp01(heights[idx + res]! + amountToDeposit * (1 - offsetX) * offsetZ);
                heights[idx + res + 1] = clamp01(heights[idx + res + 1]! + amountToDeposit * offsetX * offsetZ);
            } else {
                const amountToErode = Math.min((capacity - sediment) * erodeSpeed, -deltaHeight);
                sediment += amountToErode;

                heights[idx] = clamp01(heights[idx]! - amountToErode * (1 - offsetX) * (1 - offsetZ));
                heights[idx + 1] = clamp01(heights[idx + 1]! - amountToErode * offsetX * (1 - offsetZ));
                heights[idx + res] = clamp01(heights[idx + res]! - amountToErode * (1 - offsetX) * offsetZ);
                heights[idx + res + 1] = clamp01(heights[idx + res + 1]! - amountToErode * offsetX * offsetZ);
            }

            speed = Math.sqrt(Math.max(0.01, speed * speed + deltaHeight * gravity));
            water *= 1 - evaporateSpeed;
            posX = newPosX;
            posZ = newPosZ;
        }
    }
};

/** Applies talus-angle thermal erosion (scree relaxation) in place. */
export const applyThermalErosion = (
    heights: Float32Array,
    descriptor: TerrainDescriptor,
    options: ThermalErosionOptions = {}
): void => {
    validateTerrainDescriptor(descriptor);
    const res = descriptor.resolution;
    if (heights.length !== res * res) {
        throw new TerrainError(
            `Height buffer length ${heights.length} does not match resolution ${res}.`,
            TerrainErrorCode.HEIGHTMAP_SIZE_MISMATCH
        );
    }

    const iterations = Math.max(1, Math.trunc(options.iterations ?? 24));
    const talusAngleDeg = Math.max(5, Math.min(80, options.talusAngleDeg ?? 38));
    const strength = Math.max(0.05, Math.min(0.5, options.strength ?? 0.35));

    const cellSpan = descriptor.width / Math.max(res - 1, 1);
    const maxHeight = Math.max(descriptor.maxHeight, 1e-4);
    const talusDelta = (Math.tan((talusAngleDeg * Math.PI) / 180) * cellSpan) / maxHeight;

    const scratch = new Float32Array(heights.length);
    const offsets = [-res, res, -1, 1];

    for (let iter = 0; iter < iterations; iter += 1) {
        scratch.set(heights);
        for (let z = 1; z < res - 1; z += 1) {
            const row = z * res;
            for (let x = 1; x < res - 1; x += 1) {
                const idx = row + x;
                const h = scratch[idx]!;
                let maxDiff = 0;
                let totalExcess = 0;

                for (let n = 0; n < 4; n += 1) {
                    const diff = h - scratch[idx + offsets[n]!]!;
                    if (diff > talusDelta) {
                        totalExcess += diff - talusDelta;
                        if (diff > maxDiff) maxDiff = diff;
                    }
                }

                if (totalExcess <= 0 || maxDiff <= talusDelta) continue;
                const transfer = (maxDiff - talusDelta) * strength;
                heights[idx] = clamp01(heights[idx]! - transfer);

                for (let n = 0; n < 4; n += 1) {
                    const nIdx = idx + offsets[n]!;
                    const diff = h - scratch[nIdx]!;
                    if (diff > talusDelta) {
                        const share = ((diff - talusDelta) / totalExcess) * transfer;
                        heights[nIdx] = clamp01(heights[nIdx]! + share);
                    }
                }
            }
        }
    }
};
