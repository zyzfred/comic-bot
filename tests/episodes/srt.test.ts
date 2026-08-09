import { expect, test } from "vitest";

import {
  frameToMilliseconds,
  frameToSrtTimestamp,
  millisecondsToFrame,
  renderEpisodeSrt,
  renderPunctuationFreeSrt,
} from "../../src/episodes/srt";

test("SRT uses one-based cues, Episode-local zero, and deterministic 30-fps milliseconds", () => {
  expect(
    renderEpisodeSrt([
      { startFrame: 0, endFrame: 1, text: "甲。" },
      { startFrame: 1, endFrame: 30, text: "乙。" },
    ]),
  ).toBe(
    [
      "1",
      "00:00:00,000 --> 00:00:00,033",
      "甲。",
      "",
      "2",
      "00:00:00,033 --> 00:00:01,000",
      "乙。",
    ].join("\n"),
  );
});

test("final SRT display removes punctuation without changing cues or timings", () => {
  expect(
    renderPunctuationFreeSrt(
      "1\n00:00:00,000 --> 00:00:00,033\n“甲”，踏入山门！\n\n" +
        "2\n00:00:00,033 --> 00:00:01,000\nHello, world...",
    ),
  ).toBe(
    "1\n00:00:00,000 --> 00:00:00,033\n甲踏入山门\n\n" +
      "2\n00:00:00,033 --> 00:00:01,000\nHello world",
  );
});

test("final SRT display rejects a cue containing only punctuation", () => {
  expect(() =>
    renderPunctuationFreeSrt(
      "1\n00:00:00,000 --> 00:00:01,000\n……？！",
    ),
  ).toThrowError(
    expect.objectContaining({ code: "episode_timeline.semantic_invalid" }),
  );
});

test("final SRT display rejects invisible selectors left behind by punctuation", () => {
  for (const text of ["‼️", "。‍", "？\ufe0f\u200d"]) {
    expect(() =>
      renderPunctuationFreeSrt(
        `1\n00:00:00,000 --> 00:00:01,000\n${text}`,
      ),
    ).toThrowError(
      expect.objectContaining({ code: "episode_timeline.semantic_invalid" }),
    );
  }
});

test("SRT canonicalizes multiline cue endings and rejects cue-breaking blank lines", () => {
  expect(
    renderEpisodeSrt([
      { startFrame: 0, endFrame: 30, text: "第一行\r\n第二行" },
    ]),
  ).toContain("第一行\n第二行");
  expect(
    renderEpisodeSrt([
      { startFrame: 0, endFrame: 30, text: "  保留首尾空格  " },
    ]),
  ).toContain("\n  保留首尾空格  ");
  expect(() =>
    renderEpisodeSrt([
      { startFrame: 0, endFrame: 30, text: "第一行\n\n第二行" },
    ]),
  ).toThrowError(expect.objectContaining({
    code: "episode_timeline.semantic_invalid",
  }));
});

test("30-fps frame rounding is monotonic and round-trips every frame through 24 hours", () => {
  const framesInTwentyFourHours = 24 * 60 * 60 * 30;
  let firstFailure:
    | {
        frame: number;
        milliseconds: number;
        parsedMilliseconds: number;
        roundTripFrame: number;
        roundingErrorMilliseconds: number;
      }
    | undefined;
  let previousMilliseconds = -1;

  for (let frame = 0; frame <= framesInTwentyFourHours; frame += 1) {
    const milliseconds = frameToMilliseconds(frame);
    const parsedMilliseconds = parseSrtTimestamp(frameToSrtTimestamp(frame));
    const roundTripFrame = millisecondsToFrame(milliseconds);
    const roundingErrorMilliseconds = Math.abs(
      parsedMilliseconds - (frame * 1_000) / 30,
    );
    if (
      milliseconds <= previousMilliseconds ||
      parsedMilliseconds !== milliseconds ||
      roundTripFrame !== frame ||
      roundingErrorMilliseconds > 0.5
    ) {
      firstFailure = {
        frame,
        milliseconds,
        parsedMilliseconds,
        roundTripFrame,
        roundingErrorMilliseconds,
      };
      break;
    }
    previousMilliseconds = milliseconds;
  }

  expect(firstFailure).toBeUndefined();
});

function parseSrtTimestamp(value: string): number {
  const match = /^(\d+):(\d{2}):(\d{2}),(\d{3})$/u.exec(value);
  if (match === null) {
    return Number.NaN;
  }
  const [, hours, minutes, seconds, milliseconds] = match;
  return (
    (((Number(hours) * 60 + Number(minutes)) * 60 + Number(seconds)) * 1_000) +
    Number(milliseconds)
  );
}
