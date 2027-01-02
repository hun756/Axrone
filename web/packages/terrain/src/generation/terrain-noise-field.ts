import type { ResolvedTerrainNoiseOptions, TerrainNoiseOptions } from '../types';
import { resolveTerrainNoiseOptions } from '../types';
import {
    createValueNoiseLattice,
    sampleValueNoise,
    type ValueNoiseLattice,
} from '../internal/value-noise';

/**
 * Continuous world-space deterministic value-noise height field.
 *
 * The same noise options always produce the same field, and the field can be
 * sampled at arbitrary world positions or rows, which is what chunk streaming
 * and endless terrain generation need. Sampling `sampleHeight(gridX, gridZ)`
 * at grid coordinates matches `generateNoiseHeightmap` exactly.
 */
export class TerrainNoiseField {
    private readonly _options: ResolvedTerrainNoiseOptions;
    private readonly _lattice: ValueNoiseLattice;
    private readonly _amplitudeSum: number;

    constructor(noiseOptions: TerrainNoiseOptions = {}) {
        this._options = resolveTerrainNoiseOptions(noiseOptions);
        this._lattice = createValueNoiseLattice(this._options.seed);

        let amplitudeSum = 0;
        let amplitude = 1;
        for (let octave = 0; octave < this._options.octaves; octave += 1) {
            amplitudeSum += amplitude;
            amplitude *= this._options.persistence;
        }
        this._amplitudeSum = amplitudeSum;
    }

    /** Resolved noise options used by this field. */
    get options(): ResolvedTerrainNoiseOptions {
        return this._options;
    }

    /** Samples the normalized height in `[0, 1]` at a world-space XZ position. */
    sampleHeight(worldX: number, worldZ: number): number {
        const x = worldX + this._options.offsetX;
        const z = worldZ + this._options.offsetZ;

        let total = 0;
        let octaveAmplitude = 1;
        let octaveFrequency = this._options.frequency;

        for (let octave = 0; octave < this._options.octaves; octave += 1) {
            total +=
                sampleValueNoise(this._lattice, x * octaveFrequency, z * octaveFrequency) *
                octaveAmplitude;
            octaveAmplitude *= this._options.persistence;
            octaveFrequency *= this._options.lacunarity;
        }

        return total / this._amplitudeSum;
    }

    /** Samples a straight row of normalized heights into `destination`. */
    sampleRow(
        startX: number,
        worldZ: number,
        stepX: number,
        destination: Float32Array
    ): void {
        for (let index = 0; index < destination.length; index += 1) {
            destination[index] = this.sampleHeight(startX + index * stepX, worldZ);
        }
    }
}
