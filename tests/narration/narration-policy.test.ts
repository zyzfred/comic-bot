import { expect, test } from "vitest";

import {
  calculateManualPaddingGap,
  countNarrationCharacters,
  DEFAULT_NARRATION_SETTINGS,
  planNarrationRate,
} from "../../src/shared/narration-policy";

test("new narration uses the dense male defaults", () => {
  expect(DEFAULT_NARRATION_SETTINGS).toEqual({
    voiceGender: "male",
    charactersPerMinute: 320,
    pausesSeconds: {
      intraSentence: 0.1,
      interSentence: 0.1,
      paragraph: 0.1,
    },
  });
});

test("preflight slows a predicted under-five-minute narration to 300 characters per minute", () => {
  expect(planNarrationRate(1_599)).toEqual({
    charactersPerMinute: 300,
    estimatedDurationSeconds: 319.8,
    usedFallback: true,
  });
});

test("preflight applies the fallback to a configured preferred rate", () => {
  expect(planNarrationRate(1_800, 450)).toEqual({
    charactersPerMinute: 300,
    estimatedDurationSeconds: 360,
    usedFallback: true,
  });
});

test("preflight keeps the preferred rate at the exact five-minute boundary", () => {
  expect(planNarrationRate(1_600)).toEqual({
    charactersPerMinute: 320,
    estimatedDurationSeconds: 300,
    usedFallback: false,
  });
});

test("actual locked duration leaves an exact non-blocking Manual Padding Gap", () => {
  expect(calculateManualPaddingGap(8_940)).toEqual({
    durationFrames: 60,
    durationSeconds: 2,
    blocksProduction: false,
  });
});

test("a five-minute locked narration has no Manual Padding Gap", () => {
  expect(calculateManualPaddingGap(9_000)).toBeNull();
});

test.each([
  ["Chinese punctuation", "天地，初开！", 4],
  ["ASCII punctuation", "A-9_B!", 3],
  ["CRLF layout", "天\r\n地", 2],
  ["an ignored emoji and one astral CJK code point", "天🙂\uD840\uDC00", 2],
  ["MiniMax controls", "天<#1.25#>(breath)地", 2],
] as const)(
  "preflight counts speakable code points for %s",
  (_label, text, expected) => {
    expect(countNarrationCharacters(text)).toBe(expected);
  },
);
