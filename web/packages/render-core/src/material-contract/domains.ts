import type { MaterialDomainDefinition, MaterialDomainId } from './types';
import { CAP_PARTIAL, CAP_SUPPORTED, CAP_UNSUPPORTED, NATIVE_PENDING_NOTE, makeCapabilities } from './slots';

export const MATERIAL_DOMAINS: readonly MaterialDomainDefinition[] = Object.freeze([
    {
        id: 'surface',
        label: 'Surface',
        description: '3D and 2D geometry surfaces rendered into opaque, cutout, or blended scene passes.',
        defaultModelId: 'pbr',
        supportsVertexOffset: true,
        supportsDepthOffset: true,
        capabilities: makeCapabilities(CAP_SUPPORTED, CAP_PARTIAL, {
            standard: 'Full surface lighting, cutout, alpha blend, and multi-pass outline execution.',
            minimal: 'Reduced light budget and disabled advanced PBR lobes.',
            native: 'C# native runtime covers core PBR/Unlit only; extended models follow in native wave.',
        }),
    },
    {
        id: 'decal',
        label: 'Decal',
        description: 'Overlay projection surfaces with depth-biased blending onto existing geometry.',
        defaultModelId: 'decal',
        supportsVertexOffset: true,
        supportsDepthOffset: true,
        capabilities: makeCapabilities(CAP_SUPPORTED, CAP_UNSUPPORTED, {
            standard: 'Decal blending, angle fade, and depth bias execute via gltf/decal.',
            minimal: 'Minimal profile disables projected decal passes.',
            native: NATIVE_PENDING_NOTE,
        }),
    },
    {
        id: 'post-process',
        label: 'Post-Process',
        description: 'Screen-space full-frame compositing and color grading contract.',
        defaultModelId: 'post-process',
        supportsVertexOffset: false,
        supportsDepthOffset: true,
        capabilities: makeCapabilities(CAP_SUPPORTED, CAP_PARTIAL, {
            standard: 'Color grading, tint, vignette, and blend factor execute via post-process/contract.',
            minimal: 'Reduced screen-space passes without depth-based masking.',
            native: NATIVE_PENDING_NOTE,
        }),
    },
    {
        id: 'volume',
        label: 'Volume',
        description:
            'Volumetric density raymarching with Beer-Lambert absorption and Henyey-Greenstein phase scattering.',
        defaultModelId: 'volume',
        supportsVertexOffset: false,
        supportsDepthOffset: false,
        capabilities: [
            {
                profile: 'webgl2-standard',
                status: CAP_SUPPORTED,
                notes: 'Volumetric raymarch pass executes Beer-Lambert density and anisotropic scattering via gltf/volume.',
            },
            {
                profile: 'webgl2-minimal',
                status: CAP_UNSUPPORTED,
                notes: 'Volumetric raymarching is unsupported on the minimal profile.',
            },
            {
                profile: 'native',
                status: CAP_UNSUPPORTED,
                notes: NATIVE_PENDING_NOTE,
            },
        ],
    },
]);

const MATERIAL_DOMAINS_BY_ID: ReadonlyMap<MaterialDomainId, MaterialDomainDefinition> = new Map<
    MaterialDomainId,
    MaterialDomainDefinition
>(MATERIAL_DOMAINS.map((domain) => [domain.id, domain]));

export const listMaterialDomains = (): readonly MaterialDomainDefinition[] => MATERIAL_DOMAINS;

export const getMaterialDomainDefinition = (
    id: string
): MaterialDomainDefinition | undefined => MATERIAL_DOMAINS_BY_ID.get(id as MaterialDomainId);
