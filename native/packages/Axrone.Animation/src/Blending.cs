namespace Axrone.Animation;

/// <summary>Pose-space kernels: forward kinematics plus override/weighted/additive blends.</summary>
public static class BlendingKernels
{
    /// <summary>Local-to-world hierarchy compose in evaluation order.</summary>
    [SkipLocalsInit]
    public static void ForwardKinematics(Rig rig, AnimationFrame localFrame, Span<Vec3> worldT, Span<Quat> worldR, Span<Vec3> worldS)
    {
        ArgumentNullException.ThrowIfNull(rig);
        ArgumentNullException.ThrowIfNull(localFrame);

        ReadOnlySpan<Vec3> locT = localFrame.ReadTranslations();
        ReadOnlySpan<Quat> locR = localFrame.ReadRotations();
        ReadOnlySpan<Vec3> locS = localFrame.ReadScales();
        ReadOnlySpan<int> order = rig.EvaluationOrder;
        ReadOnlySpan<int> parents = rig.Parents;

        for (int i = 0; i < order.Length; i++)
        {
            int b = order[i];
            int p = parents[b];
            if (p == -1)
            {
                worldT[b] = locT[b];
                worldR[b] = locR[b];
                worldS[b] = locS[b];
            }
            else
            {
                FastMath.ConcatenateLocal(worldT[p], worldR[p], worldS[p], locT[b], locR[b], locS[b], out worldT[b], out worldR[b], out worldS[b]);
            }
        }
    }

    /// <summary>
    /// Override blend with optional bone mask. Unmasked runs the vectorized fast path
    /// with copy-through at the alpha extremes.
    /// </summary>
    [SkipLocalsInit]
    public static void BlendFrame(AnimationFrame target, AnimationFrame baseFrame, AnimationFrame overlayFrame, float alpha, AnimationMask? mask = null)
    {
        ArgumentNullException.ThrowIfNull(target);
        ArgumentNullException.ThrowIfNull(baseFrame);
        ArgumentNullException.ThrowIfNull(overlayFrame);

        if (baseFrame.BoneCount != overlayFrame.BoneCount || target.BoneCount != baseFrame.BoneCount)
        {
            AnimationThrowHelper.ThrowEvaluation(AnimationErrorCode.ValidationClipMismatch, "Mismatched bone count in BlendFrame.");
        }

        bool masked = mask is { } maskValue && !maskValue.IsUnmasked;
        if (!masked)
        {
            if (alpha <= 0.0f)
            {
                target.CopyFrom(baseFrame);
                return;
            }

            if (alpha >= 1.0f)
            {
                target.CopyFrom(overlayFrame);
                return;
            }
        }

        float t = FastMath.Clamp01(alpha);
        int boneCount = baseFrame.BoneCount;

        ReadOnlySpan<Vec3> baseT = baseFrame.ReadTranslations();
        ReadOnlySpan<Quat> baseR = baseFrame.ReadRotations();
        ReadOnlySpan<Vec3> baseS = baseFrame.ReadScales();

        ReadOnlySpan<Vec3> overT = overlayFrame.ReadTranslations();
        ReadOnlySpan<Quat> overR = overlayFrame.ReadRotations();
        ReadOnlySpan<Vec3> overS = overlayFrame.ReadScales();

        Span<Vec3> dstT = target.GetTranslations();
        Span<Quat> dstR = target.GetRotations();
        Span<Vec3> dstS = target.GetScales();

        if (!masked)
        {
            FastMath.VectorizedLerp(
                MemoryMarshal.Cast<Vec3, float>(baseT),
                MemoryMarshal.Cast<Vec3, float>(overT),
                t,
                MemoryMarshal.Cast<Vec3, float>(dstT));
            FastMath.VectorizedLerp(
                MemoryMarshal.Cast<Vec3, float>(baseS),
                MemoryMarshal.Cast<Vec3, float>(overS),
                t,
                MemoryMarshal.Cast<Vec3, float>(dstS));
            for (int i = 0; i < boneCount; i++)
            {
                dstR[i] = FastMath.Slerp(baseR[i], overR[i], t);
            }
        }
        else
        {
            AnimationMask activeMask = mask!.Value;
            for (int i = 0; i < boneCount; i++)
            {
                if (!activeMask.IsEnabled(i))
                {
                    dstT[i] = baseT[i];
                    dstR[i] = baseR[i];
                    dstS[i] = baseS[i];
                    continue;
                }

                dstT[i] = Vec3.Lerp(baseT[i], overT[i], t);
                dstR[i] = FastMath.Slerp(baseR[i], overR[i], t);
                dstS[i] = Vec3.Lerp(baseS[i], overS[i], t);
            }
        }

        BlendCurves(target, baseFrame, overlayFrame, t);
    }

    private static void BlendCurves(AnimationFrame target, AnimationFrame baseFrame, AnimationFrame overlayFrame, float t)
    {
        Span<float> dst = target.Curves.AsSpan();
        ReadOnlySpan<float> baseC = baseFrame.Curves.AsSpan();
        ReadOnlySpan<float> overC = overlayFrame.Curves.AsSpan();
        int count = Math.Min(dst.Length, Math.Min(baseC.Length, overC.Length));

        for (int i = 0; i < count; i++)
        {
            dst[i] = (baseC[i] * (1.0f - t)) + (overC[i] * t);
        }
    }

    /// <summary>
    /// Normalized weighted average over N frames with hemisphere-consistent
    /// Quat accumulation. Zero total weight falls back to rest.
    /// </summary>
    [SkipLocalsInit]
    public static void BlendWeightedFrames(AnimationFrame target, ReadOnlySpan<AnimationFrame> frames, ReadOnlySpan<float> weights, Rig rig)
    {
        ArgumentNullException.ThrowIfNull(target);
        ArgumentNullException.ThrowIfNull(rig);

        if (frames.Length != weights.Length)
        {
            AnimationThrowHelper.ThrowEvaluation(
                AnimationErrorCode.ValidationInvalidArgument,
                $"Blend frame/weight count mismatch ({frames.Length} vs {weights.Length}).");
        }

        float totalWeight = 0.0f;
        for (int i = 0; i < weights.Length; i++)
        {
            if (frames[i].BoneCount != target.BoneCount)
            {
                AnimationThrowHelper.ThrowEvaluation(
                    AnimationErrorCode.ValidationClipMismatch,
                    $"Blend child {i} has {frames[i].BoneCount} bones, target has {target.BoneCount}.");
            }

            totalWeight += EffectiveWeight(weights[i]);
        }

        if (totalWeight <= AnimationConstants.BlendEpsilon)
        {
            target.ResetToRest(rig);
            return;
        }

        int boneCount = target.BoneCount;
        Span<Vec3> dstT = target.GetTranslations();
        Span<Quat> dstR = target.GetRotations();
        Span<Vec3> dstS = target.GetScales();
        Span<float> dstC = target.Curves.AsSpan();

        dstT.Clear();
        dstS.Clear();
        dstC.Clear();

        Vec4[] accQ = ArrayPool<Vec4>.Shared.Rent(boneCount);
        Quat[] reference = ArrayPool<Quat>.Shared.Rent(boneCount);
        try
        {
            Span<Vec4> acc = accQ.AsSpan(0, boneCount);
            acc.Clear();
            bool referenceCaptured = false;

            // Frame-outer order: each source frame is walked once, sequentially,
            // while the target lanes act as the accumulators.
            for (int i = 0; i < frames.Length; i++)
            {
                float w = EffectiveWeight(weights[i]);
                if (w <= 0.0f)
                {
                    continue;
                }

                AnimationFrame frame = frames[i];
                ReadOnlySpan<Vec3> ft = frame.ReadTranslations();
                ReadOnlySpan<Quat> fr = frame.ReadRotations();
                ReadOnlySpan<Vec3> fs = frame.ReadScales();
                ReadOnlySpan<float> fc = frame.Curves.AsSpan();

                if (!referenceCaptured)
                {
                    fr[..boneCount].CopyTo(reference);
                    referenceCaptured = true;
                }

                for (int b = 0; b < boneCount; b++)
                {
                    dstT[b] += ft[b] * w;
                    dstS[b] += fs[b] * w;

                    Quat q = fr[b];
                    Quat basis = reference[b];
                    float dot = (q.X * basis.X) + (q.Y * basis.Y) + (q.Z * basis.Z) + (q.W * basis.W);
                    Vec4 lane = new(q.X, q.Y, q.Z, q.W);
                    acc[b] += dot < 0.0f ? -lane * w : lane * w;
                }

                int curveCount = Math.Min(dstC.Length, fc.Length);
                for (int c = 0; c < curveCount; c++)
                {
                    dstC[c] += fc[c] * w;
                }
            }

            float invWeight = 1.0f / totalWeight;
            for (int b = 0; b < boneCount; b++)
            {
                dstT[b] *= invWeight;
                dstS[b] *= invWeight;
                Vec4 q = acc[b];
                dstR[b] = Quat.Normalize(new Quat(q.X, q.Y, q.Z, q.W));
            }

            for (int c = 0; c < dstC.Length; c++)
            {
                dstC[c] *= invWeight;
            }
        }
        finally
        {
            ArrayPool<Vec4>.Shared.Return(accQ);
            ArrayPool<Quat>.Shared.Return(reference);
        }
    }

    [MethodImpl(MethodImplOptions.AggressiveInlining)]
    private static float EffectiveWeight(float weight) =>
        float.IsFinite(weight) && weight > 0.0f ? weight : 0.0f;

    /// <summary>
    /// Additive blend: rest-relative deltas scaled by alpha onto the base pose.
    /// Rotation deltas ride the rest-inverse sandwich with slerp-scaled magnitude.
    /// </summary>
    [SkipLocalsInit]
    public static void ApplyAdditiveFrame(AnimationFrame target, AnimationFrame baseFrame, AnimationFrame additiveFrame, Rig rig, float alpha, AnimationMask? mask = null, AnimationFrame? referenceFrame = null)
    {
        ArgumentNullException.ThrowIfNull(target);
        ArgumentNullException.ThrowIfNull(baseFrame);
        ArgumentNullException.ThrowIfNull(additiveFrame);
        ArgumentNullException.ThrowIfNull(rig);

        float a = FastMath.Clamp01(alpha);
        int boneCount = target.BoneCount;

        ReadOnlySpan<Vec3> referenceT = referenceFrame is not null ? referenceFrame.ReadTranslations() : default;
        ReadOnlySpan<Quat> referenceR = referenceFrame is not null ? referenceFrame.ReadRotations() : default;
        ReadOnlySpan<Vec3> referenceS = referenceFrame is not null ? referenceFrame.ReadScales() : default;

        ReadOnlySpan<Vec3> baseT = baseFrame.ReadTranslations();
        ReadOnlySpan<Quat> baseR = baseFrame.ReadRotations();
        ReadOnlySpan<Vec3> baseS = baseFrame.ReadScales();

        ReadOnlySpan<Vec3> addT = additiveFrame.ReadTranslations();
        ReadOnlySpan<Quat> addR = additiveFrame.ReadRotations();
        ReadOnlySpan<Vec3> addS = additiveFrame.ReadScales();

        ReadOnlySpan<float> rest = rig.RestPoseBuffer;
        int rotBase = boneCount * 3;
        int scaleBase = boneCount * 7;

        Span<Vec3> dstT = target.GetTranslations();
        Span<Quat> dstR = target.GetRotations();
        Span<Vec3> dstS = target.GetScales();

        for (int i = 0; i < boneCount; i++)
        {
            if (mask.HasValue && !mask.Value.IsEnabled(i))
            {
                continue;
            }

            int tOff = i * 3;
            int rOff = rotBase + (i * 4);
            int sOff = scaleBase + (i * 3);

            Vec3 restT = new(rest[tOff], rest[tOff + 1], rest[tOff + 2]);
            Quat restR = new(rest[rOff], rest[rOff + 1], rest[rOff + 2], rest[rOff + 3]);
            Vec3 restS = new(rest[sOff], rest[sOff + 1], rest[sOff + 2]);

            Vec3 referenceTranslation = referenceFrame is not null ? referenceT[i] : restT;
            Quat referenceRotation = referenceFrame is not null ? referenceR[i] : restR;
            Vec3 referenceScale = referenceFrame is not null ? referenceS[i] : restS;

            dstT[i] = baseT[i] + ((addT[i] - referenceTranslation) * a);
            dstS[i] = baseS[i] + ((addS[i] - referenceScale) * a);

            Quat invRest = Quat.Inverse(referenceRotation);
            Quat delta = Quat.Concatenate(invRest, addR[i]);
            Quat scaledDelta = FastMath.Slerp(Quat.Identity, delta, a);
            dstR[i] = Quat.Normalize(baseR[i] * scaledDelta);
        }

        Span<float> dstC = target.Curves.AsSpan();
        ReadOnlySpan<float> baseC = baseFrame.Curves.AsSpan();
        ReadOnlySpan<float> addC = additiveFrame.Curves.AsSpan();
        ReadOnlySpan<float> referenceC = referenceFrame is not null ? referenceFrame.Curves.AsSpan() : default;
        int curveCount = Math.Min(dstC.Length, Math.Min(baseC.Length, addC.Length));
        if (referenceFrame is not null)
        {
            curveCount = Math.Min(curveCount, referenceC.Length);
        }

        for (int i = 0; i < curveCount; i++)
        {
            float reference = referenceFrame is not null ? referenceC[i] : 0.0f;
            dstC[i] = baseC[i] + ((addC[i] - reference) * a);
        }
    }
}
