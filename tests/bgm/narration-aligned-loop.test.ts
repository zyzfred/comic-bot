import { expect, test } from "vitest";

import { narrationAlignedBgmLoopSegments } from "../../src/bgm/narration-aligned-loop";

test("a six-minute narration uses full 152-second passes then the final minute from the song tail", () => {
  const segments = narrationAlignedBgmLoopSegments({
    timelineDurationFrames: 10_800,
    sourceDurationFrames: 4_560,
    crossfadeFrames: 60,
    finalFadeOutFrames: 60,
  });

  expect(segments).toEqual([
    {
      timelineStartFrame: 0,
      timelineEndFrame: 4_560,
      sourceStartFrame: 0,
      sourceEndFrame: 4_560,
      fadeInFrames: 0,
      fadeOutFrames: 60,
    },
    {
      timelineStartFrame: 4_500,
      timelineEndFrame: 9_060,
      sourceStartFrame: 0,
      sourceEndFrame: 4_560,
      fadeInFrames: 60,
      fadeOutFrames: 60,
    },
    {
      timelineStartFrame: 9_000,
      timelineEndFrame: 10_800,
      sourceStartFrame: 2_760,
      sourceEndFrame: 4_560,
      fadeInFrames: 60,
      fadeOutFrames: 60,
    },
  ]);
});

test("the 151.424-second default BGM keeps two-second overlaps at 30 fps", () => {
  const segments = narrationAlignedBgmLoopSegments({
    timelineDurationFrames: 10_800,
    sourceDurationFrames: 4_543,
    crossfadeFrames: 60,
    finalFadeOutFrames: 60,
  });

  expect(segments.map((segment) => segment.timelineStartFrame)).toEqual([
    0, 4_483, 8_966,
  ]);
  expect(segments.at(-1)).toMatchObject({
    timelineEndFrame: 10_800,
    sourceStartFrame: 2_709,
    sourceEndFrame: 4_543,
    fadeInFrames: 60,
    fadeOutFrames: 60,
  });
});

test("a narration shorter than any uploaded song takes only the song tail", () => {
  expect(
    narrationAlignedBgmLoopSegments({
      timelineDurationFrames: 1_800,
      sourceDurationFrames: 4_560,
      crossfadeFrames: 60,
      finalFadeOutFrames: 60,
    }),
  ).toEqual([
    {
      timelineStartFrame: 0,
      timelineEndFrame: 1_800,
      sourceStartFrame: 2_760,
      sourceEndFrame: 4_560,
      fadeInFrames: 0,
      fadeOutFrames: 60,
    },
  ]);
});

test("crossfades are safely capped for an arbitrarily short uploaded song", () => {
  const segments = narrationAlignedBgmLoopSegments({
    timelineDurationFrames: 75,
    sourceDurationFrames: 30,
    crossfadeFrames: 60,
    finalFadeOutFrames: 60,
  });

  expect(segments.map((segment) => segment.timelineStartFrame)).toEqual([
    0, 15, 30, 45,
  ]);
  expect(segments.at(-1)).toEqual({
    timelineStartFrame: 45,
    timelineEndFrame: 75,
    sourceStartFrame: 0,
    sourceEndFrame: 30,
    fadeInFrames: 15,
    fadeOutFrames: 15,
  });
});
