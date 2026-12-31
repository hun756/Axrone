import { TerrainError, TerrainErrorCode } from '../errors';
import { isTerrainFoliageDensityPayload } from '../foliage/terrain-foliage-density';
import { isTerrainHoleDataPayload } from '../holes/terrain-holes';
import { isTerrainHeightDataPayload } from '../sculpt/terrain-height-codec';
import type { ShaperStackDocument } from '../shaper/shaper-stack';
import { isTerrainSplatDataPayload } from '../splat/terrain-splat-codec';
import {
    DEFAULT_TERRAIN_NOISE_OPTIONS,
    TERRAIN_MAX_FOLIAGE_LAYERS,
    TERRAIN_MAX_LAYERS,
    isTerrainResolution,
    isTerrainSplatResolution,
    resolveTerrainNoiseOptions,
    validateTerrainDescriptor,
    validateTerrainFoliageLayers,
    validateTerrainLayers,
    type ResolvedTerrainNoiseOptions,
    type TerrainDescriptor,
    type TerrainFoliageLayer,
    type TerrainLayer,
    type TerrainNoiseOptions,
    type TerrainResolution,
    type TerrainSourceKind,
    type TerrainSplatResolution,
} from '../types';

/**
 * Versioned, portable `TerrainData` asset contract.
 *
 * Separates heavy terrain payloads (heightmap, splat weight map, foliage
 * density buffers, layer descriptors) from the scene JSON so scenes stay
 * lightweight, diffable, and shareable across prefabs and scenes.
 */
export const TERRAIN_DATA_FORMAT = 'axrone.terrain/data' as const;
export const TERRAIN_DATA_VERSION = 1 as const;
export const TERRAIN_DATA_EXTENSION = '.terrain.json' as const;

const TERRAIN_SOURCE_KINDS: readonly TerrainSourceKind[] = [
    'flat',
    'noise',
    'heightmap',
    'sculpted',
];

const DEFAULT_TERRAIN_DESCRIPTOR: TerrainDescriptor = Object.freeze({
    width: 100,
    length: 100,
    maxHeight: 30,
    resolution: 129,
});

const DEFAULT_TERRAIN_SPLAT_RESOLUTION: TerrainSplatResolution = 128;
const DEFAULT_TERRAIN_FOLIAGE_SEED = 4242;

export interface TerrainDataDocument {
    readonly format: typeof TERRAIN_DATA_FORMAT;
    readonly version: typeof TERRAIN_DATA_VERSION;
    readonly source: TerrainSourceKind;
    readonly heightmapAsset: string;
    readonly heightData: string;
    readonly descriptor: TerrainDescriptor;
    readonly noise: ResolvedTerrainNoiseOptions;
    readonly layers: readonly TerrainLayer[];
    readonly splatResolution: TerrainSplatResolution;
    readonly splatData: string;
    readonly foliageLayers: readonly TerrainFoliageLayer[];
    readonly foliageData: readonly string[];
    readonly foliageSeed: number;
    /** Optional foliage wind sway strength in `[0, 1]`. */
    readonly foliageWindStrength?: number;
    /** Optional bit-packed `athl1:` cave/tunnel hole mask. */
    readonly holeData?: string;
    /** Optional non-destructive `ShaperStack` op-journal. */
    readonly shaperStack?: ShaperStackDocument | null;
}

export interface CreateTerrainDataDocumentInput {
    readonly source?: TerrainSourceKind;
    readonly heightmapAsset?: string;
    readonly heightData?: string;
    readonly width?: number;
    readonly length?: number;
    readonly maxHeight?: number;
    readonly resolution?: TerrainResolution;
    readonly descriptor?: Partial<TerrainDescriptor>;
    readonly noise?: TerrainNoiseOptions;
    readonly layers?: readonly TerrainLayer[];
    readonly splatResolution?: TerrainSplatResolution;
    readonly splatData?: string;
    readonly foliageLayers?: readonly TerrainFoliageLayer[];
    readonly foliageData?: readonly string[];
    readonly foliageSeed?: number;
    readonly foliageWindStrength?: number;
    readonly holeData?: string;
    readonly shaperStack?: ShaperStackDocument | null;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

const isSourceKind = (value: unknown): value is TerrainSourceKind =>
    TERRAIN_SOURCE_KINDS.includes(value as TerrainSourceKind);

const cloneFrozenLayer = (layer: TerrainLayer): TerrainLayer => {
    const out: {
        id: string;
        name: string;
        textureAsset: string;
        tiling: number;
        normalTextureAsset?: string;
        ormTextureAsset?: string;
        heightTextureAsset?: string;
        normalStrength?: number;
        tintHex?: string;
        roughness?: number;
        blendContrast?: number;
    } = {
        id: layer.id,
        name: layer.name,
        textureAsset: layer.textureAsset,
        tiling: layer.tiling,
    };
    if (layer.normalTextureAsset) out.normalTextureAsset = layer.normalTextureAsset;
    if (layer.ormTextureAsset) out.ormTextureAsset = layer.ormTextureAsset;
    if (layer.heightTextureAsset) out.heightTextureAsset = layer.heightTextureAsset;
    if (layer.normalStrength !== undefined && Number.isFinite(layer.normalStrength)) {
        out.normalStrength = layer.normalStrength;
    }
    if (typeof layer.tintHex === 'string' && layer.tintHex.length > 0) {
        out.tintHex = layer.tintHex;
    }
    if (layer.roughness !== undefined && Number.isFinite(layer.roughness)) {
        out.roughness = Math.max(0, Math.min(1, layer.roughness));
    }
    if (layer.blendContrast !== undefined && Number.isFinite(layer.blendContrast)) {
        out.blendContrast = Math.max(0.01, Math.min(1, layer.blendContrast));
    }
    return Object.freeze(out);
};

const cloneFrozenFoliageLayer = (layer: TerrainFoliageLayer): TerrainFoliageLayer => {
    const out: {
        id: string;
        name: string;
        meshAsset: string;
        density: number;
        minScale: number;
        maxScale: number;
        alignToNormal: boolean;
        maxSlopeDeg: number;
        tintHex?: string;
        lod0Distance?: number;
        lod1Distance?: number;
        cullDistance?: number;
    } = {
        id: layer.id,
        name: layer.name,
        meshAsset: layer.meshAsset,
        density: layer.density,
        minScale: layer.minScale,
        maxScale: layer.maxScale,
        alignToNormal: layer.alignToNormal,
        maxSlopeDeg: layer.maxSlopeDeg,
    };
    if (typeof layer.tintHex === 'string' && layer.tintHex.length > 0) {
        out.tintHex = layer.tintHex;
    }
    if (layer.lod0Distance !== undefined && Number.isFinite(layer.lod0Distance)) {
        out.lod0Distance = Math.max(5, layer.lod0Distance);
    }
    if (layer.lod1Distance !== undefined && Number.isFinite(layer.lod1Distance)) {
        out.lod1Distance = Math.max(10, layer.lod1Distance);
    }
    if (layer.cullDistance !== undefined && Number.isFinite(layer.cullDistance)) {
        out.cullDistance = Math.max(20, layer.cullDistance);
    }
    return Object.freeze(out);
};

/** Creates a validated, deeply frozen {@link TerrainDataDocument}. */
export const createTerrainDataDocument = (
    input: CreateTerrainDataDocumentInput = {}
): TerrainDataDocument => {
    const descriptor: TerrainDescriptor = Object.freeze({
        width: input.descriptor?.width ?? input.width ?? DEFAULT_TERRAIN_DESCRIPTOR.width,
        length: input.descriptor?.length ?? input.length ?? DEFAULT_TERRAIN_DESCRIPTOR.length,
        maxHeight:
            input.descriptor?.maxHeight ?? input.maxHeight ?? DEFAULT_TERRAIN_DESCRIPTOR.maxHeight,
        resolution:
            input.descriptor?.resolution ?? input.resolution ?? DEFAULT_TERRAIN_DESCRIPTOR.resolution,
    });

    const document: TerrainDataDocument = Object.freeze({
        format: TERRAIN_DATA_FORMAT,
        version: TERRAIN_DATA_VERSION,
        source: input.source ?? 'noise',
        heightmapAsset: input.heightmapAsset ?? '',
        heightData: input.heightData ?? '',
        descriptor,
        noise: resolveTerrainNoiseOptions(input.noise ?? DEFAULT_TERRAIN_NOISE_OPTIONS),
        layers: Object.freeze((input.layers ?? []).map(cloneFrozenLayer)),
        splatResolution: input.splatResolution ?? DEFAULT_TERRAIN_SPLAT_RESOLUTION,
        splatData: input.splatData ?? '',
        foliageLayers: Object.freeze((input.foliageLayers ?? []).map(cloneFrozenFoliageLayer)),
        foliageData: Object.freeze([...(input.foliageData ?? [])]),
        foliageSeed: Math.trunc(input.foliageSeed ?? DEFAULT_TERRAIN_FOLIAGE_SEED),
        ...(input.foliageWindStrength !== undefined && Number.isFinite(input.foliageWindStrength)
            ? { foliageWindStrength: Math.max(0, Math.min(1, input.foliageWindStrength)) }
            : {}),
        ...(input.holeData ? { holeData: input.holeData } : {}),
        ...(input.shaperStack ? { shaperStack: input.shaperStack } : {}),
    });

    validateTerrainDataDocument(document);
    return document;
};

/** Validates structural and semantic invariants of a {@link TerrainDataDocument}. */
export const validateTerrainDataDocument = (document: TerrainDataDocument): void => {
    if (document.format !== TERRAIN_DATA_FORMAT) {
        throw new TerrainError(
            `Unsupported terrain data format: ${String(document.format)}.`,
            TerrainErrorCode.VALIDATION_FAILED,
            { format: document.format }
        );
    }

    if (document.version !== TERRAIN_DATA_VERSION) {
        throw new TerrainError(
            `Unsupported terrain data version: ${String(document.version)}.`,
            TerrainErrorCode.VALIDATION_FAILED,
            { version: document.version }
        );
    }

    if (!isSourceKind(document.source)) {
        throw new TerrainError(
            `Invalid terrain source kind: ${String(document.source)}.`,
            TerrainErrorCode.VALIDATION_FAILED,
            { source: document.source }
        );
    }

    validateTerrainDescriptor(document.descriptor);
    resolveTerrainNoiseOptions(document.noise);

    if (!isTerrainSplatResolution(document.splatResolution)) {
        throw new TerrainError(
            `Invalid splat resolution: ${String(document.splatResolution)}.`,
            TerrainErrorCode.INVALID_RESOLUTION,
            { splatResolution: document.splatResolution }
        );
    }

    validateTerrainLayers(document.layers);
    validateTerrainFoliageLayers(document.foliageLayers);

    if (document.heightData.length > 0 && !isTerrainHeightDataPayload(document.heightData)) {
        throw new TerrainError(
            'Invalid terrain heightData payload prefix.',
            TerrainErrorCode.SOURCE_DECODE_FAILED
        );
    }

    if (document.splatData.length > 0 && !isTerrainSplatDataPayload(document.splatData)) {
        throw new TerrainError(
            'Invalid terrain splatData payload prefix.',
            TerrainErrorCode.SOURCE_DECODE_FAILED
        );
    }

    if (document.foliageData.length > TERRAIN_MAX_FOLIAGE_LAYERS) {
        throw new TerrainError(
            `Terrain supports at most ${TERRAIN_MAX_FOLIAGE_LAYERS} foliage data payloads, received ${document.foliageData.length}.`,
            TerrainErrorCode.VALIDATION_FAILED,
            { count: document.foliageData.length }
        );
    }

    for (let index = 0; index < document.foliageData.length; index += 1) {
        const payload = document.foliageData[index];
        if (payload && !isTerrainFoliageDensityPayload(payload)) {
            throw new TerrainError(
                `Invalid terrain foliageData payload prefix at index ${index}.`,
                TerrainErrorCode.SOURCE_DECODE_FAILED,
                { index }
            );
        }
    }

    if (document.holeData && !isTerrainHoleDataPayload(document.holeData)) {
        throw new TerrainError(
            'Invalid terrain holeData payload prefix.',
            TerrainErrorCode.SOURCE_DECODE_FAILED
        );
    }

    if (!Number.isFinite(document.foliageSeed)) {
        throw new TerrainError(
            `Invalid foliage seed: ${String(document.foliageSeed)}.`,
            TerrainErrorCode.VALIDATION_FAILED,
            { foliageSeed: document.foliageSeed }
        );
    }
};

/** Fast structural type guard usable before invoking full parsing. */
export const isTerrainDataDocument = (value: unknown): value is TerrainDataDocument => {
    if (!isRecord(value)) {
        return false;
    }

    return (
        value.format === TERRAIN_DATA_FORMAT &&
        value.version === TERRAIN_DATA_VERSION &&
        isSourceKind(value.source) &&
        isRecord(value.descriptor) &&
        isTerrainResolution(Number(value.descriptor.resolution))
    );
};

/** Serializes a validated {@link TerrainDataDocument} to stable JSON text. */
export const serializeTerrainDataDocument = (
    document: TerrainDataDocument,
    space = 2
): string => {
    validateTerrainDataDocument(document);
    return JSON.stringify(document, null, space);
};

const parseLayers = (value: unknown): TerrainLayer[] => {
    if (!Array.isArray(value)) {
        return [];
    }

    const result: TerrainLayer[] = [];
    for (let index = 0; index < Math.min(value.length, TERRAIN_MAX_LAYERS); index += 1) {
        const entry = value[index];
        if (!isRecord(entry)) {
            throw new TerrainError(
                `Invalid terrain layer at index ${index}.`,
                TerrainErrorCode.VALIDATION_FAILED,
                { index }
            );
        }

        const parsedLayer: {
            id: string;
            name: string;
            textureAsset: string;
            tiling: number;
            normalTextureAsset?: string;
            ormTextureAsset?: string;
            heightTextureAsset?: string;
            normalStrength?: number;
            tintHex?: string;
            roughness?: number;
            blendContrast?: number;
        } = {
            id: typeof entry.id === 'string' ? entry.id : '',
            name: typeof entry.name === 'string' ? entry.name : `Layer ${index + 1}`,
            textureAsset: typeof entry.textureAsset === 'string' ? entry.textureAsset : '',
            tiling: Number(entry.tiling),
        };
        if (typeof entry.normalTextureAsset === 'string' && entry.normalTextureAsset.length > 0) {
            parsedLayer.normalTextureAsset = entry.normalTextureAsset;
        }
        if (typeof entry.ormTextureAsset === 'string' && entry.ormTextureAsset.length > 0) {
            parsedLayer.ormTextureAsset = entry.ormTextureAsset;
        }
        if (typeof entry.heightTextureAsset === 'string' && entry.heightTextureAsset.length > 0) {
            parsedLayer.heightTextureAsset = entry.heightTextureAsset;
        }
        if (typeof entry.normalStrength === 'number' && Number.isFinite(entry.normalStrength)) {
            parsedLayer.normalStrength = entry.normalStrength;
        }
        if (typeof entry.tintHex === 'string' && entry.tintHex.length > 0) {
            parsedLayer.tintHex = entry.tintHex;
        }
        if (typeof entry.roughness === 'number' && Number.isFinite(entry.roughness)) {
            parsedLayer.roughness = Math.max(0, Math.min(1, entry.roughness));
        }
        if (typeof entry.blendContrast === 'number' && Number.isFinite(entry.blendContrast)) {
            parsedLayer.blendContrast = Math.max(0.01, Math.min(1, entry.blendContrast));
        }
        result.push(parsedLayer);
    }

    return result;
};

const parseFoliageLayers = (value: unknown): TerrainFoliageLayer[] => {
    if (!Array.isArray(value)) {
        return [];
    }

    const result: TerrainFoliageLayer[] = [];
    for (let index = 0; index < Math.min(value.length, TERRAIN_MAX_FOLIAGE_LAYERS); index += 1) {
        const entry = value[index];
        if (!isRecord(entry)) {
            throw new TerrainError(
                `Invalid terrain foliage layer at index ${index}.`,
                TerrainErrorCode.VALIDATION_FAILED,
                { index }
            );
        }

        const parsedFoliage: {
            id: string;
            name: string;
            meshAsset: string;
            density: number;
            minScale: number;
            maxScale: number;
            alignToNormal: boolean;
            maxSlopeDeg: number;
            tintHex?: string;
            lod0Distance?: number;
            lod1Distance?: number;
            cullDistance?: number;
        } = {
            id: typeof entry.id === 'string' ? entry.id : '',
            name: typeof entry.name === 'string' ? entry.name : `Foliage ${index + 1}`,
            meshAsset: typeof entry.meshAsset === 'string' ? entry.meshAsset : '',
            density: Number(entry.density),
            minScale: Number(entry.minScale),
            maxScale: Number(entry.maxScale),
            alignToNormal: Boolean(entry.alignToNormal),
            maxSlopeDeg: Number(entry.maxSlopeDeg),
        };
        if (typeof entry.tintHex === 'string' && entry.tintHex.length > 0) {
            parsedFoliage.tintHex = entry.tintHex;
        }
        if (typeof entry.lod0Distance === 'number' && Number.isFinite(entry.lod0Distance)) {
            parsedFoliage.lod0Distance = Math.max(5, entry.lod0Distance);
        }
        if (typeof entry.lod1Distance === 'number' && Number.isFinite(entry.lod1Distance)) {
            parsedFoliage.lod1Distance = Math.max(10, entry.lod1Distance);
        }
        if (typeof entry.cullDistance === 'number' && Number.isFinite(entry.cullDistance)) {
            parsedFoliage.cullDistance = Math.max(20, entry.cullDistance);
        }
        result.push(parsedFoliage);
    }

    return result;
};

/** Parses and validates a JSON string or raw object into a frozen {@link TerrainDataDocument}. */
export const parseTerrainDataDocument = (source: string | unknown): TerrainDataDocument => {
    let raw: unknown = source;
    if (typeof source === 'string') {
        try {
            raw = JSON.parse(source);
        } catch (error) {
            throw new TerrainError(
                `Failed to parse terrain data JSON: ${String(error)}`,
                TerrainErrorCode.SOURCE_DECODE_FAILED
            );
        }
    }

    if (!isRecord(raw)) {
        throw new TerrainError(
            'Terrain data payload must be a JSON object.',
            TerrainErrorCode.VALIDATION_FAILED
        );
    }

    if (raw.format !== TERRAIN_DATA_FORMAT) {
        throw new TerrainError(
            `Unsupported terrain data format: ${String(raw.format)}.`,
            TerrainErrorCode.VALIDATION_FAILED,
            { format: raw.format }
        );
    }

    if (raw.version !== TERRAIN_DATA_VERSION) {
        throw new TerrainError(
            `Unsupported terrain data version: ${String(raw.version)}.`,
            TerrainErrorCode.VALIDATION_FAILED,
            { version: raw.version }
        );
    }

    const descriptorRaw = isRecord(raw.descriptor) ? raw.descriptor : {};
    const noiseRaw = isRecord(raw.noise) ? raw.noise : {};
    const foliageDataRaw = Array.isArray(raw.foliageData) ? raw.foliageData : [];

    return createTerrainDataDocument({
        source: isSourceKind(raw.source) ? raw.source : ('invalid' as TerrainSourceKind),
        heightmapAsset: typeof raw.heightmapAsset === 'string' ? raw.heightmapAsset : '',
        heightData: typeof raw.heightData === 'string' ? raw.heightData : '',
        descriptor: {
            width: Number(descriptorRaw.width),
            length: Number(descriptorRaw.length),
            maxHeight: Number(descriptorRaw.maxHeight),
            resolution: Number(descriptorRaw.resolution) as TerrainResolution,
        },
        noise: {
            seed: Number(noiseRaw.seed ?? DEFAULT_TERRAIN_NOISE_OPTIONS.seed),
            frequency: Number(noiseRaw.frequency ?? DEFAULT_TERRAIN_NOISE_OPTIONS.frequency),
            octaves: Number(noiseRaw.octaves ?? DEFAULT_TERRAIN_NOISE_OPTIONS.octaves),
            persistence: Number(noiseRaw.persistence ?? DEFAULT_TERRAIN_NOISE_OPTIONS.persistence),
            lacunarity: Number(noiseRaw.lacunarity ?? DEFAULT_TERRAIN_NOISE_OPTIONS.lacunarity),
            offsetX: Number(noiseRaw.offsetX ?? DEFAULT_TERRAIN_NOISE_OPTIONS.offsetX),
            offsetZ: Number(noiseRaw.offsetZ ?? DEFAULT_TERRAIN_NOISE_OPTIONS.offsetZ),
        },
        layers: parseLayers(raw.layers),
        splatResolution: Number(
            raw.splatResolution ?? DEFAULT_TERRAIN_SPLAT_RESOLUTION
        ) as TerrainSplatResolution,
        splatData: typeof raw.splatData === 'string' ? raw.splatData : '',
        foliageLayers: parseFoliageLayers(raw.foliageLayers),
        foliageData: foliageDataRaw.map((entry) => (typeof entry === 'string' ? entry : '')),
        foliageSeed: Number(raw.foliageSeed ?? DEFAULT_TERRAIN_FOLIAGE_SEED),
        ...(typeof raw.foliageWindStrength === 'number' && Number.isFinite(raw.foliageWindStrength)
            ? { foliageWindStrength: raw.foliageWindStrength }
            : {}),
        ...(typeof raw.holeData === 'string' && raw.holeData.length > 0
            ? { holeData: raw.holeData }
            : {}),
        ...(isRecord(raw.shaperStack) &&
        raw.shaperStack.format === 'axrone.worldfield/shaper' &&
        raw.shaperStack.version === 1
            ? { shaperStack: raw.shaperStack as unknown as ShaperStackDocument }
            : {}),
    });
};
