import { AnimationCompilationError, AnimationResolutionError } from './errors';
import { buildDelaunayTriangles } from './delaunay';
import { foldMotionDefinition } from './blend-visitor';
import { AnimationClip } from './clip';
import type { DiagnosticCode } from './blend-types';
import type {
    AnimationCompiledMotion,
    AnimationCompiledBlend1DMotion,
    AnimationCompiledBlend2DMotion,
    AnimationCompiledDirectMotion,
    AnimationCompiledAdditiveMotion,
    AnimationCompiledClipMotion,
    AnimationCompiledMotionMatchingMotion,
} from './blend-types';
import type { AnimationMotionDefinition } from './types';
import {
    createMotionMatchingSelection,
    MOTION_MATCH_DEFAULT_CONTINUITY_BIAS,
    MOTION_MATCH_DEFAULT_RESELECT_INTERVAL,
    validateMotionMatchingDefinition,
} from './motion-matching-node';

const pushDiagnostic = (code: DiagnosticCode, message: string, path: string): never => {
    throw new AnimationCompilationError(message, code, path);
};

export const compileMotion = (
    definition: AnimationMotionDefinition,
    clips: ReadonlyMap<string, AnimationClip>
): AnimationCompiledMotion =>
    foldMotionDefinition<ReadonlyMap<string, AnimationClip>, AnimationCompiledMotion>(definition, clips, {
        clip: (node, clipMap) => {
            const clip = clipMap.get(node.clipId);
            if (!clip) {
                throw new AnimationResolutionError(`Unknown animation clip '${node.clipId}'`, node.clipId);
            }
            return Object.freeze({
                kind: 'clip',
                clip,
                timeScale: node.timeScale ?? 1,
                cycleOffset: node.cycleOffset ?? 0,
            } satisfies AnimationCompiledClipMotion);
        },
        blend1d: (node, _clipMap, foldChild) => {
            if (node.children.length === 0) {
                pushDiagnostic('animation.blendGraph.empty', '1D blend trees require at least one child', node.kind);
            }
            return Object.freeze({
                kind: 'blend1d',
                parameter: node.parameter,
                children: Object.freeze(
                    [...node.children]
                        .map((child) =>
                            Object.freeze({
                                threshold: child.threshold,
                                motion: foldChild(child.motion),
                            })
                        )
                        .sort((left, right) => left.threshold - right.threshold)
                ),
            } satisfies AnimationCompiledBlend1DMotion);
        },
        blend2d: (node, _clipMap, foldChild) => {
            if (node.children.length === 0) {
                pushDiagnostic('animation.blendGraph.empty', '2D blend trees require at least one child', node.kind);
            }
            return Object.freeze({
                kind: 'blend2d',
                parameterX: node.parameterX,
                parameterY: node.parameterY,
                mode: node.mode ?? 'inverse-distance',
                triangles:
                    node.mode === 'freeform'
                        ? buildDelaunayTriangles(
                              node.children.map((child) => ({
                                  x: child.position[0],
                                  y: child.position[1],
                              }))
                          )
                        : new Int32Array(0),
                children: Object.freeze(
                    node.children.map((child) =>
                        Object.freeze({
                            x: child.position[0],
                            y: child.position[1],
                            motion: foldChild(child.motion),
                        })
                    )
                ),
            } satisfies AnimationCompiledBlend2DMotion);
        },
        direct: (node, _clipMap, foldChild) => {
            if (node.children.length === 0) {
                pushDiagnostic('animation.blendGraph.empty', 'Direct blend trees require at least one child', node.kind);
            }
            return Object.freeze({
                kind: 'direct',
                children: Object.freeze(
                    node.children.map((child) =>
                        Object.freeze({
                            parameter: child.parameter,
                            weight: child.weight ?? 1,
                            motion: foldChild(child.motion),
                        })
                    )
                ),
            } satisfies AnimationCompiledDirectMotion);
        },
        additive: (node, _clipMap, foldChild) =>
            Object.freeze({
                kind: 'additive',
                base: foldChild(node.base),
                additive: foldChild(node.additive),
                parameter: node.parameter,
                weight: node.weight ?? 1,
            } satisfies AnimationCompiledAdditiveMotion),
        motionMatching: (node, clipMap) => {
            validateMotionMatchingDefinition(node, 'motionMatching');
            if (node.database.size === 0) {
                pushDiagnostic(
                    'animation.blendGraph.empty',
                    'Motion matching requires at least one database entry',
                    node.kind
                );
            }
            return Object.freeze({
                kind: 'motionMatching',
                database: node.database,
                clips: clipMap,
                trajectoryXParameter: String(node.trajectoryXParameter),
                trajectoryZParameter: String(node.trajectoryZParameter),
                facingXParameter: String(node.facingXParameter),
                facingZParameter: String(node.facingZParameter),
                reselectIntervalSeconds:
                    node.reselectIntervalSeconds ?? MOTION_MATCH_DEFAULT_RESELECT_INTERVAL,
                continuityBias: node.continuityBias ?? MOTION_MATCH_DEFAULT_CONTINUITY_BIAS,
                state: createMotionMatchingSelection(),
            } satisfies AnimationCompiledMotionMatchingMotion);
        },
    });
