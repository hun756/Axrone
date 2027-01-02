import { createRandom } from '@axrone/random';
import { smoothstep } from './math';

const LATTICE_SIZE = 256;
const LATTICE_MASK = LATTICE_SIZE - 1;

export interface ValueNoiseLattice {
    readonly permutation: Uint8Array;
    readonly values: Float32Array;
}

/** Builds a deterministic value lattice from the seeded engine PRNG. */
export const createValueNoiseLattice = (seed: number): ValueNoiseLattice => {
    const random = createRandom(seed);
    const permutation = new Uint8Array(LATTICE_SIZE * 2);
    const values = new Float32Array(LATTICE_SIZE);

    const identity = new Uint8Array(LATTICE_SIZE);
    for (let index = 0; index < LATTICE_SIZE; index += 1) {
        identity[index] = index;
    }

    for (let index = LATTICE_SIZE - 1; index > 0; index -= 1) {
        const swapIndex = random.int(0, index);
        const held = identity[index]!;
        identity[index] = identity[swapIndex]!;
        identity[swapIndex] = held;
    }

    for (let index = 0; index < LATTICE_SIZE; index += 1) {
        permutation[index] = identity[index]!;
        permutation[index + LATTICE_SIZE] = identity[index]!;
        values[index] = random.float();
    }

    return { permutation, values };
};

const latticeValueAt = (lattice: ValueNoiseLattice, x: number, z: number): number => {
    const hashed = lattice.permutation[lattice.permutation[x & LATTICE_MASK]! + (z & LATTICE_MASK)]!;
    return lattice.values[hashed]!;
};

/** Samples bilinearly interpolated value noise with smoothstep easing. */
export const sampleValueNoise = (lattice: ValueNoiseLattice, x: number, z: number): number => {
    const x0 = Math.floor(x);
    const z0 = Math.floor(z);
    const tx = smoothstep(x - x0);
    const tz = smoothstep(z - z0);

    const topLeft = latticeValueAt(lattice, x0, z0);
    const topRight = latticeValueAt(lattice, x0 + 1, z0);
    const bottomLeft = latticeValueAt(lattice, x0, z0 + 1);
    const bottomRight = latticeValueAt(lattice, x0 + 1, z0 + 1);

    const top = topLeft + (topRight - topLeft) * tx;
    const bottom = bottomLeft + (bottomRight - bottomLeft) * tx;
    return top + (bottom - top) * tz;
};
