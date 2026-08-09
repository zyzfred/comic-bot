import type { BgmMixClip } from "../shared/bgm-contract";

export const DEFAULT_BGM_LOOP_CROSSFADE_FRAMES = 60;

export interface NarrationAlignedBgmLoopSegment {
  timelineStartFrame: number;
  timelineEndFrame: number;
  sourceStartFrame: number;
  sourceEndFrame: number;
  fadeInFrames: number;
  fadeOutFrames: number;
}

export function narrationAlignedBgmLoopProductionFrames(input: {
  timelineDurationFrames: number;
  sourceDurationFrames: number;
  crossfadeFrames: number;
}): number {
  for (const value of Object.values(input)) {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new RangeError("Invalid narration-aligned BGM loop input.");
    }
  }
  if (input.timelineDurationFrames < 1 || input.sourceDurationFrames < 1) {
    throw new RangeError("BGM and narration durations must be positive.");
  }
  if (input.timelineDurationFrames <= input.sourceDurationFrames) {
    return input.timelineDurationFrames;
  }
  const crossfadeFrames = Math.min(
    input.crossfadeFrames,
    Math.floor(input.sourceDurationFrames / 2),
  );
  const stepFrames = input.sourceDurationFrames - crossfadeFrames;
  const completeSegmentCount = Math.ceil(
    (input.timelineDurationFrames - input.sourceDurationFrames) / stepFrames,
  );
  const productionFrames =
    input.timelineDurationFrames + completeSegmentCount * crossfadeFrames;
  if (!Number.isSafeInteger(productionFrames)) {
    throw new RangeError("Narration-aligned BGM loop exceeds safe bounds.");
  }
  return productionFrames;
}

export function narrationAlignedBgmLoopSegments(input: {
  timelineDurationFrames: number;
  sourceDurationFrames: number;
  crossfadeFrames: number;
  finalFadeOutFrames: number;
}): NarrationAlignedBgmLoopSegment[] {
  for (const value of Object.values(input)) {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new RangeError("Invalid narration-aligned BGM loop input.");
    }
  }
  if (
    input.timelineDurationFrames < 1 ||
    input.sourceDurationFrames < 1
  ) {
    throw new RangeError("BGM and narration durations must be positive.");
  }
  const crossfadeFrames = Math.min(
    input.crossfadeFrames,
    Math.floor(input.sourceDurationFrames / 2),
  );
  const stepFrames = input.sourceDurationFrames - crossfadeFrames;
  const segments: NarrationAlignedBgmLoopSegment[] = [];

  if (input.timelineDurationFrames <= input.sourceDurationFrames) {
    const durationFrames = input.timelineDurationFrames;
    segments.push({
      timelineStartFrame: 0,
      timelineEndFrame: durationFrames,
      sourceStartFrame: input.sourceDurationFrames - durationFrames,
      sourceEndFrame: input.sourceDurationFrames,
      fadeInFrames: 0,
      fadeOutFrames: Math.min(
        input.finalFadeOutFrames,
        Math.floor(durationFrames / 2),
      ),
    });
    return segments;
  }

  let timelineStartFrame = 0;
  while (
    input.timelineDurationFrames - timelineStartFrame >
    input.sourceDurationFrames
  ) {
    segments.push({
      timelineStartFrame,
      timelineEndFrame: timelineStartFrame + input.sourceDurationFrames,
      sourceStartFrame: 0,
      sourceEndFrame: input.sourceDurationFrames,
      fadeInFrames: 0,
      fadeOutFrames: 0,
    });
    timelineStartFrame += stepFrames;
  }
  const tailDurationFrames =
    input.timelineDurationFrames - timelineStartFrame;
  segments.push({
    timelineStartFrame,
    timelineEndFrame: input.timelineDurationFrames,
    sourceStartFrame: input.sourceDurationFrames - tailDurationFrames,
    sourceEndFrame: input.sourceDurationFrames,
    fadeInFrames: 0,
    fadeOutFrames: 0,
  });

  for (let index = 1; index < segments.length; index += 1) {
    const previous = segments[index - 1]!;
    const current = segments[index]!;
    const previousDuration =
      previous.timelineEndFrame - previous.timelineStartFrame;
    const currentDuration =
      current.timelineEndFrame - current.timelineStartFrame;
    const transitionFrames = Math.min(
      crossfadeFrames,
      Math.floor(previousDuration / 2),
      Math.floor(currentDuration / 2),
    );
    previous.fadeOutFrames = transitionFrames;
    current.fadeInFrames = transitionFrames;
  }
  const finalSegment = segments.at(-1)!;
  finalSegment.fadeOutFrames = Math.min(
    input.finalFadeOutFrames,
    Math.floor(
      (finalSegment.timelineEndFrame - finalSegment.timelineStartFrame) / 2,
    ),
  );
  return segments;
}

export function createNarrationAlignedBgmMixClip(input: {
  id: string;
  artifactId: string;
  timelineDurationFrames: number;
  sourceDurationFrames: number;
  gainDb?: number;
}): BgmMixClip {
  const finalFadeOutFrames = Math.min(
    DEFAULT_BGM_LOOP_CROSSFADE_FRAMES,
    Math.floor(input.timelineDurationFrames / 2),
  );
  return input.timelineDurationFrames <= input.sourceDurationFrames
    ? {
        id: input.id,
        artifactId: input.artifactId,
        timelineStartFrame: 0,
        timelineEndFrame: input.timelineDurationFrames,
        sourceStartFrame:
          input.sourceDurationFrames - input.timelineDurationFrames,
        sourceEndFrame: input.sourceDurationFrames,
        gainDb: input.gainDb ?? -12,
        loop: false,
        fadeInFrames: 0,
        fadeOutFrames: finalFadeOutFrames,
      }
    : {
        id: input.id,
        artifactId: input.artifactId,
        timelineStartFrame: 0,
        timelineEndFrame: input.timelineDurationFrames,
        sourceStartFrame: 0,
        sourceEndFrame: input.sourceDurationFrames,
        gainDb: input.gainDb ?? -12,
        loop: true,
        fadeInFrames: 0,
        fadeOutFrames: finalFadeOutFrames,
      };
}
