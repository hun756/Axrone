import type {
    MaterialCapabilityStatus,
    MaterialModelCapabilityMatrixEntry,
    MaterialRenderProfileId,
} from './types';
import { CAP_PARTIAL, CAP_UNSUPPORTED } from './slots';
import { getMaterialModelDefinition } from './models';

const MINIMAL_STRIPPED_PBR_SECTIONS = new Set([
    'clearcoat',
    'sheen',
    'anisotropy',
    'subsurface',
    'iridescence',
    'transmission',
]);

export const resolveMaterialModelCapability = (
    modelId: string,
    profile: MaterialRenderProfileId
): MaterialModelCapabilityMatrixEntry | undefined =>
    getMaterialModelDefinition(modelId)?.capabilities.find(
        (entry) => entry.profile === profile
    );

export const resolveOutputSlotCapability = (
    modelId: string,
    slotKey: string,
    profile: MaterialRenderProfileId
): MaterialCapabilityStatus => {
    const model = getMaterialModelDefinition(modelId);
    const slot = model?.outputSlots.find((entry) => entry.key === slotKey);
    if (!model || !slot) {
        return CAP_UNSUPPORTED;
    }

    const modelCapability =
        model.capabilities.find((entry) => entry.profile === profile)?.status ?? CAP_UNSUPPORTED;
    if (modelCapability === CAP_UNSUPPORTED || slot.capability === CAP_UNSUPPORTED) {
        return CAP_UNSUPPORTED;
    }

    if (profile === 'native') {
        return slot.stage === 'fragment' &&
            (model.id === 'pbr' || model.id === 'unlit') &&
            slot.section === 'surface' &&
            slot.key !== 'opacityMap'
            ? CAP_PARTIAL
            : CAP_UNSUPPORTED;
    }

    if (profile === 'webgl2-minimal') {
        if (model.id === 'pbr' && MINIMAL_STRIPPED_PBR_SECTIONS.has(slot.section)) {
            return CAP_UNSUPPORTED;
        }
        if (modelCapability === CAP_PARTIAL && slot.section !== 'surface') {
            return CAP_PARTIAL;
        }
    }

    return slot.capability;
};
