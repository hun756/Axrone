import type { ResolvedTerrainNoiseOptions, TerrainDescriptor, TerrainNoiseOptions } from '../types';
import { resolveTerrainNoiseOptions, validateTerrainDescriptor } from '../types';
import { TerrainHeightmap } from '../heightmap/terrain-heightmap';
import { createValueNoiseLattice, sampleValueNoise } from '../internal/value-noise';

/**
 * Generates a normalized fractional-Brownian-motion heightmap. Identical
 * descriptor + options always yield the identical heightmap (deterministic
 * seeded engine PRNG).
 */
export const generateNoiseHeightmap = (
    descriptor: TerrainDescriptor,
    noiseOptions: TerrainNoiseOptions = {}
): TerrainHeightmap => {
    validateTerrainDescriptor(descriptor);
    const options: ResolvedTerrainNoiseOptions = resolveTerrainNoiseOptions(noiseOptions);
    const lattice = createValueNoiseLattice(options.seed);

    const { resolution, width, length } = descriptor;
    const heights = new Float32Array(resolution * resolution);

    let amplitudeSum = 0;
    let amplitude = 1;
    for (let octave = 0; octave < options.octaves; octave += 1) {
        amplitudeSum += amplitude;
        amplitude *= options.persistence;
    }

    for (let gridZ = 0; gridZ < resolution; gridZ += 1) {
        const worldZ = (gridZ / (resolution - 1)) * length + options.offsetZ;

        for (let gridX = 0; gridX < resolution; gridX += 1) {
            const worldX = (gridX / (resolution - 1)) * width + options.offsetX;

            let total = 0;
            let octaveAmplitude = 1;
            let octaveFrequency = options.frequency;

            for (let octave = 0; octave < options.octaves; octave += 1) {
                total +=
                    sampleValueNoise(lattice, worldX * octaveFrequency, worldZ * octaveFrequency) *
                    octaveAmplitude;
                octaveAmplitude *= options.persistence;
                octaveFrequency *= options.lacunarity;
            }

            heights[gridZ * resolution + gridX] = total / amplitudeSum;
        }
    }

    return TerrainHeightmap.fromRawHeights(resolution, heights);
};
