import type {
  BgmBeat,
  BgmBeatMapDocument,
  BgmEnergySection,
} from "../shared/bgm-contract";
import type {
  EpisodeNarrationSegment,
  EpisodeSubtitleEvent,
  EpisodeTimelineDocument,
  EpisodeTimelineMarker,
} from "../shared/episode-timeline-contract";
import { storyboardTargetShotCount } from "../shared/storyboard-api";
import {
  STORYBOARD_CONTRACT_LIMITS,
  StoryboardContractProblem,
} from "../shared/storyboard-contract";

export const STORYBOARD_TARGET_SHOT_FRAMES = 5 * 30;
export const STORYBOARD_SHOTS_PER_AGENT_WINDOW = 12;

const semanticBoundarySnapFrames = 2 * 30;
const minimumSlotFrames = 2 * 30;

export interface StoryboardCadenceSlot {
  ordinal: number;
  startFrame: number;
  endFrame: number;
  narrationSegmentIds: string[];
}

export interface StoryboardCadencePlan {
  targetShotCount: number;
  targetShotFrames: number;
  slots: StoryboardCadenceSlot[];
}

export interface StoryboardBeatContext {
  beats: BgmBeat[];
  sections: BgmEnergySection[];
}

export interface StoryboardGenerationWindow {
  index: number;
  count: number;
  startFrame: number;
  endFrame: number;
  shotSlots: StoryboardCadenceSlot[];
  narrationSegments: EpisodeNarrationSegment[];
  subtitleEvents: EpisodeSubtitleEvent[];
  markers: EpisodeTimelineMarker[];
  beatContext: StoryboardBeatContext;
}

export function createStoryboardCadencePlan(
  timeline: Pick<
    EpisodeTimelineDocument,
    "durationFrames" | "narrationSegments" | "subtitleEvents" | "markers"
  >,
  beatMap: Pick<BgmBeatMapDocument, "tracks">,
): StoryboardCadencePlan {
  const targetShotCount = storyboardTargetShotCount(timeline.durationFrames);
  if (targetShotCount > STORYBOARD_CONTRACT_LIMITS.shots) {
    throw new StoryboardContractProblem(
      "storyboard_director.resource_limit",
      ["cadence.shots"],
    );
  }
  const boundaryPriorities = semanticBoundaryPriorities(timeline, beatMap);
  const feasibleMinimumSlotFrames = Math.max(
    1,
    Math.min(
      minimumSlotFrames,
      Math.floor(timeline.durationFrames / targetShotCount),
    ),
  );
  const boundaries = [0];
  for (let index = 1; index < targetShotCount; index += 1) {
    const ideal = Math.round(
      (timeline.durationFrames * index) / targetShotCount,
    );
    const previous = boundaries[index - 1]!;
    const remainingSlots = targetShotCount - index;
    const minimum = previous + feasibleMinimumSlotFrames;
    const maximum =
      timeline.durationFrames - remainingSlots * feasibleMinimumSlotFrames;
    const snapped = [...boundaryPriorities.entries()]
      .filter(
        ([frame]) =>
          frame >= minimum &&
          frame <= maximum &&
          Math.abs(frame - ideal) <= semanticBoundarySnapFrames,
      )
      .sort(
        ([leftFrame, leftPriority], [rightFrame, rightPriority]) =>
          Math.abs(leftFrame - ideal) - Math.abs(rightFrame - ideal) ||
          rightPriority - leftPriority ||
          leftFrame - rightFrame,
      )[0]?.[0];
    boundaries.push(clamp(snapped ?? ideal, minimum, maximum));
  }
  boundaries.push(timeline.durationFrames);

  const slots = boundaries.slice(0, -1).map((startFrame, index) => {
    const endFrame = boundaries[index + 1]!;
    return {
      ordinal: index + 1,
      startFrame,
      endFrame,
      narrationSegmentIds: narrationIdsForRange(
        timeline.narrationSegments,
        startFrame,
        endFrame,
      ),
    };
  });
  return {
    targetShotCount,
    targetShotFrames: STORYBOARD_TARGET_SHOT_FRAMES,
    slots,
  };
}

export function createStoryboardGenerationWindows(
  timeline: EpisodeTimelineDocument,
  beatMap: BgmBeatMapDocument,
  plan: StoryboardCadencePlan,
): StoryboardGenerationWindow[] {
  const slotGroups: StoryboardCadenceSlot[][] = [];
  for (
    let index = 0;
    index < plan.slots.length;
    index += STORYBOARD_SHOTS_PER_AGENT_WINDOW
  ) {
    slotGroups.push(
      plan.slots.slice(index, index + STORYBOARD_SHOTS_PER_AGENT_WINDOW),
    );
  }
  return slotGroups.map((shotSlots, index) => {
    const startFrame = shotSlots[0]!.startFrame;
    const endFrame = shotSlots.at(-1)!.endFrame;
    const referencedNarrationIds = new Set(
      shotSlots.flatMap(({ narrationSegmentIds }) => narrationSegmentIds),
    );
    return {
      index: index + 1,
      count: slotGroups.length,
      startFrame,
      endFrame,
      shotSlots: structuredClone(shotSlots),
      narrationSegments: timeline.narrationSegments
        .filter(
          (segment) =>
            referencedNarrationIds.has(segment.id) ||
            (segment.endFrame > startFrame && segment.startFrame < endFrame),
        )
        .map((segment) => structuredClone(segment)),
      subtitleEvents: overlapping(timeline.subtitleEvents, startFrame, endFrame),
      markers: timeline.markers
        .filter(({ frame }) => frame >= startFrame && frame <= endFrame)
        .map((marker) => structuredClone(marker)),
      beatContext: {
        beats: beatMap.tracks
          .flatMap(({ beats }) => beats)
          .filter(({ frame }) => frame >= startFrame && frame <= endFrame)
          .map((beat) => structuredClone(beat)),
        sections: beatMap.tracks
          .flatMap(({ sections }) => sections)
          .filter(
            (section) =>
              section.endFrame > startFrame && section.startFrame < endFrame,
          )
          .map((section) => structuredClone(section)),
      },
    };
  });
}

function semanticBoundaryPriorities(
  timeline: Pick<
    EpisodeTimelineDocument,
    "durationFrames" | "narrationSegments" | "subtitleEvents" | "markers"
  >,
  beatMap: Pick<BgmBeatMapDocument, "tracks">,
): Map<number, number> {
  const priorities = new Map<number, number>();
  const add = (frame: number, priority: number) => {
    if (frame <= 0 || frame >= timeline.durationFrames) return;
    priorities.set(frame, Math.max(priority, priorities.get(frame) ?? 0));
  };
  timeline.narrationSegments.forEach(({ startFrame, endFrame }) => {
    add(startFrame, 10);
    add(endFrame, 10);
  });
  timeline.subtitleEvents.forEach(({ startFrame, endFrame }) => {
    add(startFrame, 15);
    add(endFrame, 15);
  });
  timeline.markers.forEach(({ frame, kind }) =>
    add(frame, kind === "story_boundary" || kind === "section" ? 50 : 25),
  );
  beatMap.tracks.forEach(({ beats, sections }) => {
    beats.forEach(({ frame, kind }) => add(frame, kind === "downbeat" ? 30 : 20));
    sections.forEach(({ startFrame, endFrame }) => {
      add(startFrame, 35);
      add(endFrame, 35);
    });
  });
  return priorities;
}

function narrationIdsForRange(
  segments: readonly EpisodeNarrationSegment[],
  startFrame: number,
  endFrame: number,
): string[] {
  const ids = segments
    .filter(
      (segment) =>
        segment.endFrame > startFrame && segment.startFrame < endFrame,
    )
    .map(({ id }) => id);
  if (ids.length > 0) return ids;
  const nearest = [...segments].sort(
    (left, right) =>
      distanceToRange(left, startFrame, endFrame) -
        distanceToRange(right, startFrame, endFrame) ||
      left.startFrame - right.startFrame,
  )[0];
  return nearest === undefined ? [] : [nearest.id];
}

function overlapping<
  T extends { startFrame: number; endFrame: number },
>(items: readonly T[], startFrame: number, endFrame: number): T[] {
  return items
    .filter((item) => item.endFrame > startFrame && item.startFrame < endFrame)
    .map((item) => structuredClone(item));
}

function distanceToRange(
  item: { startFrame: number; endFrame: number },
  startFrame: number,
  endFrame: number,
): number {
  if (item.endFrame <= startFrame) return startFrame - item.endFrame;
  if (item.startFrame >= endFrame) return item.startFrame - endFrame;
  return 0;
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value));
}
