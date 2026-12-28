export type PhysicsLayerMap = Readonly<Record<string, number>>;

export interface PhysicsLayerMatrix<TLayers extends PhysicsLayerMap = PhysicsLayerMap> {
    readonly layers: TLayers;
    /** Returns the single-bit categoryBits value for a named layer. */
    bit(layer: Extract<keyof TLayers, string>): number;
    /** Combines one or more named layers into a bitmask. */
    mask(...layers: readonly Extract<keyof TLayers, string>[]): number;
    /** Enables or disables symmetric collision between two named layers. */
    setCollision(
        layerA: Extract<keyof TLayers, string>,
        layerB: Extract<keyof TLayers, string>,
        enabled: boolean
    ): void;
    /** Checks whether two named layers collide in O(1). */
    canCollide(
        layerA: Extract<keyof TLayers, string>,
        layerB: Extract<keyof TLayers, string>
    ): boolean;
    /** Returns the precomputed maskBits for a named layer. */
    getMaskFor(layer: Extract<keyof TLayers, string>): number;
    /** Creates a Box2D/Axrone-compatible filter object for a named layer. */
    filterFor(layer: Extract<keyof TLayers, string>): {
        readonly categoryBits: number;
        readonly maskBits: number;
        readonly groupIndex: number;
    };
}

/**
 * Defines a named 32-layer collision matrix backed by a flat Uint32Array.
 * Replaces manual bitshift math (`1 << 0`, `(1 << 1) | (1 << 2)`) with
 * compile-time checked layer names and O(1) runtime lookups.
 */
export function definePhysicsLayers<const TLayers extends PhysicsLayerMap>(
    layers: TLayers
): PhysicsLayerMatrix<TLayers> {
    const masks = new Uint32Array(32);
    masks.fill(0xffffffff);

    const resolveIndex = (name: string): number => {
        const index = layers[name];
        if (index === undefined || !Number.isInteger(index) || index < 0 || index > 31) {
            throw new RangeError(`Invalid physics layer '${name}' (must be an integer 0..31)`);
        }
        return index;
    };

    // Validate all layer indices upfront
    for (const name of Object.keys(layers)) {
        resolveIndex(name);
    }

    const matrix: PhysicsLayerMatrix<TLayers> = {
        layers,
        bit(layer) {
            return (1 << resolveIndex(layer)) >>> 0;
        },
        mask(...names) {
            let result = 0;
            for (let i = 0; i < names.length; i++) {
                result |= (1 << resolveIndex(names[i])) >>> 0;
            }
            return result >>> 0;
        },
        setCollision(layerA, layerB, enabled) {
            const a = resolveIndex(layerA);
            const b = resolveIndex(layerB);
            const bitA = (1 << a) >>> 0;
            const bitB = (1 << b) >>> 0;
            if (enabled) {
                masks[a] = (masks[a] | bitB) >>> 0;
                masks[b] = (masks[b] | bitA) >>> 0;
            } else {
                masks[a] = (masks[a] & ~bitB) >>> 0;
                masks[b] = (masks[b] & ~bitA) >>> 0;
            }
        },
        canCollide(layerA, layerB) {
            const a = resolveIndex(layerA);
            const b = resolveIndex(layerB);
            return (masks[a] & ((1 << b) >>> 0)) !== 0;
        },
        getMaskFor(layer) {
            return masks[resolveIndex(layer)] >>> 0;
        },
        filterFor(layer) {
            const index = resolveIndex(layer);
            return {
                categoryBits: (1 << index) >>> 0,
                maskBits: masks[index] >>> 0,
                groupIndex: 0,
            };
        },
    };

    return Object.freeze(matrix);
}
