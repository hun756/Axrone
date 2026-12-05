import { describe, expect, it } from 'vitest';
import { AnimationController } from '../controller';
import { AnimationClip } from '../clip';
import { AnimationCurveLayout, AnimationFrame, AnimationPose } from '../pose';
import { AnimationParameterStore } from '../parameters';
import { AnimationRig } from '../rig';
import { AnimationMotionMatchDatabase } from '../motion-matching';
import { AnimationScratchPool, BlendScratchContext } from '../blend-scratch';
import { AnimationValidationError } from '../errors';
import { blendWorldPose } from '../physics-pose';
import { collectMotionEvents, compileMotion, extractMotionRootDelta } from '../blend-tree';
import type { AnimationControllerEvent, AnimationMotionDefinition } from '../types';

const rig = new AnimationRig({ bones: [{ name: 'root' }] });
const curveLayout = new AnimationCurveLayout();

describe('animation P0 audit regressions', () => {
    it('#1 freeform 2D blend events use barycentric triangle weights instead of IDW', () => {
        const clips = new Map<string, AnimationClip>([
            [
                'a',
                new AnimationClip(
                    { id: 'a', duration: 1, tracks: [], events: [{ name: 'evt_a', time: 0.5 }] },
                    rig,
                    curveLayout
                ),
            ],
            ['b', new AnimationClip({ id: 'b', duration: 1, tracks: [] }, rig, curveLayout)],
            ['c', new AnimationClip({ id: 'c', duration: 1, tracks: [] }, rig, curveLayout)],
            ['d', new AnimationClip({ id: 'd', duration: 1, tracks: [] }, rig, curveLayout)],
        ]);

        // Square: a=(0,0), b=(1,0), c=(0,1), d=(1,1)
        // At (0.9, 0.9), the point lies inside triangle (b, c, d) or (d, ...) depending on diagonal,
        // wait: diagonal is either (a,d) or (b,c). Let's use a point strictly inside triangle (b=(1,0), c=(0,1), d=(1,1))
        // wait: if diagonal is (b,c), (0.9, 0.9) is strictly in (b, c, d) -> weight(a) === 0!
        // To be independent of diagonal choice, use 4 points where 'a' is outside the hull of (b,c,d)?
        // Better: a=(0, 2), b=(-1, 0), c=(1, 0), d=(0, -2) -> diagonal is (b,c)!
        // Any point with y < 0 (e.g. (0, -1)) is strictly inside (b, c, d), so barycentric weight(a) === 0,
        // whereas IDW gives weight(a) > 0.
        const motion = compileMotion(
            {
                kind: 'blend2d',
                parameterX: 'x',
                parameterY: 'y',
                mode: 'freeform',
                children: [
                    { position: [0, 2], motion: { kind: 'clip', clipId: 'a' } },
                    { position: [-1, 0], motion: { kind: 'clip', clipId: 'b' } },
                    { position: [1, 0], motion: { kind: 'clip', clipId: 'c' } },
                    { position: [0, -2], motion: { kind: 'clip', clipId: 'd' } },
                ],
            },
            clips
        );

        const params = new AnimationParameterStore([
            { name: 'x', kind: 'float', defaultValue: 0 },
            { name: 'y', kind: 'float', defaultValue: -1 },
        ]);

        const out: AnimationControllerEvent[] = [];
        collectMotionEvents(motion, 0.4, 0.6, false, params, 'base', 'locomotion', 1, 1, out);

        expect(out).toHaveLength(0);
    });

    it('#2 blend2d root delta remains consistent and finite across weighted children', () => {
        const clips = new Map<string, AnimationClip>([
            [
                'forward',
                new AnimationClip(
                    {
                        id: 'forward',
                        tracks: [{ target: 'root', path: 'translation', times: [0, 1], values: [0, 0, 0, 2, 0, 0] }],
                    },
                    rig,
                    curveLayout
                ),
            ],
            [
                'idle',
                new AnimationClip(
                    {
                        id: 'idle',
                        tracks: [{ target: 'root', path: 'translation', times: [0, 1], values: [0, 0, 0, 0, 0, 0] }],
                    },
                    rig,
                    curveLayout
                ),
            ],
            [
                'side',
                new AnimationClip(
                    {
                        id: 'side',
                        tracks: [{ target: 'root', path: 'translation', times: [0, 1], values: [0, 0, 0, 0, 0, 2] }],
                    },
                    rig,
                    curveLayout
                ),
            ],
        ]);

        const motion = compileMotion(
            {
                kind: 'blend2d',
                parameterX: 'x',
                parameterY: 'y',
                mode: 'freeform',
                children: [
                    { position: [0, 0], motion: { kind: 'clip', clipId: 'idle' } },
                    { position: [1, 0], motion: { kind: 'clip', clipId: 'forward' } },
                    { position: [0, 1], motion: { kind: 'clip', clipId: 'side' } },
                ],
            } satisfies AnimationMotionDefinition,
            clips
        );

        const params = new AnimationParameterStore([
            { name: 'x', kind: 'float', defaultValue: 0.5 },
            { name: 'y', kind: 'float', defaultValue: 0.5 },
        ]);
        const context = {
            rig,
            parameters: params,
            restFrame: new AnimationFrame(rig, curveLayout),
            scratch: new AnimationScratchPool(rig, curveLayout),
            blendScratch: new BlendScratchContext(),
        };
        const outTranslation = new Float32Array(3);
        const outRotation = new Float32Array([0, 0, 0, 1]);

        extractMotionRootDelta(motion, 0, 0.5, false, 0, rig, params, outTranslation, outRotation, context);

        expect(outTranslation[0]).toBeCloseTo(0.5, 4);
        expect(outTranslation[2]).toBeCloseTo(0.5, 4);
    });

    it('#3 _countMotionTracks counts motionMatching tracks in controller profile', () => {
        const database = new AnimationMotionMatchDatabase([
            {
                id: 'walk',
                features: [
                    { time: 0, trajectoryPosition: [0, 0, 0], facingDirection: [1, 0, 0] },
                    { time: 0.5, trajectoryPosition: [0.5, 0, 0], facingDirection: [1, 0, 0] },
                ],
            },
        ]);

        const controller = new AnimationController({
            rig: { bones: [{ name: 'root' }] },
            parameters: [
                { name: 'tx', kind: 'float', defaultValue: 0 },
                { name: 'tz', kind: 'float', defaultValue: 0 },
                { name: 'fx', kind: 'float', defaultValue: 1 },
                { name: 'fz', kind: 'float', defaultValue: 0 },
            ],
            clips: [
                {
                    id: 'walk',
                    tracks: [
                        { target: 'root', path: 'translation', times: [0, 1], values: [0, 0, 0, 1, 0, 0] },
                    ],
                },
            ],
            layers: [
                {
                    id: 'base',
                    stateMachine: {
                        entryState: 'mm',
                        states: [
                            {
                                id: 'mm',
                                motion: {
                                    kind: 'motionMatching',
                                    database,
                                    trajectoryXParameter: 'tx',
                                    trajectoryZParameter: 'tz',
                                    facingXParameter: 'fx',
                                    facingZParameter: 'fz',
                                },
                            },
                        ],
                    },
                },
            ],
        });

        controller.update(0.016);
        expect(controller.profile.sampledTrackCount).toBeGreaterThan(0);
    });

    it('#4 dispose() releases internal controller collections and caches', () => {
        const controller = new AnimationController({
            rig: { bones: [{ name: 'root' }] },
            clips: [
                {
                    id: 'idle',
                    tracks: [{ target: 'root', path: 'translation', times: [0, 1], values: [0, 0, 0, 0, 0, 0] }],
                },
            ],
            layers: [
                {
                    id: 'base',
                    stateMachine: {
                        entryState: 'idle',
                        states: [{ id: 'idle', motion: { kind: 'clip', clipId: 'idle' } }],
                    },
                },
            ],
        });

        controller.update(0.016);
        expect(controller.clips.size).toBe(1);

        controller.dispose();

        expect(controller.clips.size).toBe(0);
        expect(controller.events).toHaveLength(0);
        expect(controller.activeClips).toHaveLength(0);
    });

    it('physics-pose throws typed AnimationValidationError when spans are too small', () => {
        const pose = new AnimationPose(rig.boneCount).reset(rig);
        expect(() =>
            blendWorldPose(rig, pose, new Float32Array(0), new Float32Array(0))
        ).toThrow(AnimationValidationError);
    });
});
